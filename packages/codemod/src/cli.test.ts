import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import packageJson from "../package.json";
import { runMintlify } from "./runner";

const execFileAsync = promisify(execFile);
const builtCli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));

const MANIFEST_HINT =
  "ℹ topik lint needs a project manifest (.topik.yaml) that lists wiki.yaml as a wiki source: https://github.com/subtopik/topik/blob/main/docs/resources/manifest.md";
const PATCH_HINT =
  "ℹ Paths in the patch are relative to the converted directory. In a Git repository, apply it from the repository root with git apply --directory=<path of that directory>";

const runMock = vi.hoisted(() => vi.fn());
vi.mock("@drizzle-team/brocli", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@drizzle-team/brocli")>()),
  run: runMock,
}));
vi.mock("./runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./runner")>();
  return { ...actual, runMintlify: vi.fn(actual.runMintlify) };
});

describe("codemod CLI file results", () => {
  let dir: string;
  const originalExitCode = process.exitCode;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "topik-codemod-cli-"));
    process.exitCode = undefined;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.resetModules();
    process.exitCode = originalExitCode;
  });

  async function runCli(dryRun = false) {
    runMock.mockImplementationOnce(async ([command]) => {
      await command.handler({ dir, dryRun, keepExtension: false });
    });
    await import("./cli");
  }

  test.skipIf(process.platform === "win32")("escapes file names and errors", async () => {
    const name = "a\u001b[31m\n✓ converted\u202e";
    await writeFile(join(dir, `${name}.md`), "# Existing\n");
    await writeFile(join(dir, `${name}.mdx`), "<Note>Text</Note>\n");
    await runCli(true);
    vi.resetModules();
    vi.mocked(runMintlify).mockRejectedValueOnce(new Error(`EACCES: scandir '${name}'`));
    await runCli(true);

    const printed = [...vi.mocked(console.log).mock.calls, ...vi.mocked(console.error).mock.calls]
      .flat()
      .map(String);
    const escaped = String.raw`a\u001b[31m\n✓ converted\u202e`;
    expect(printed).toContain(`  would convert ${escaped}.mdx`);
    expect(printed).toContain(
      `✗ ${escaped}.mdx — Skipping rename: destination ${escaped}.md already exists`,
    );
    expect(printed).toContain(`✗ EACCES: scandir '${escaped}'`);
    expect(printed.join("")).not.toMatch(/[\p{Cc}\p{Bidi_Control}]/u);
    expect(process.exitCode).toBe(1);
  });

  test.each([false, true])(
    "reports collisions and processes other files (dry run: %s)",
    async (dryRun) => {
      await writeFile(join(dir, "blocked.md"), "# Existing\n");
      await writeFile(join(dir, "blocked.mdx"), "# Source\n");
      await writeFile(join(dir, "good.mdx"), "<Note>Good.</Note>\n");

      await runCli(dryRun);

      expect(console.error).toHaveBeenCalledWith(
        "✗ blocked.mdx — Skipping rename: destination blocked.md already exists",
      );
      expect(console.error).toHaveBeenCalledWith("✗ 1 file(s) failed");
      expect(console.log).toHaveBeenCalledWith("  skipped blocked.mdx (error)");
      expect(console.log).toHaveBeenCalledWith(
        `  ${dryRun ? "would convert" : "converted"} good.mdx → good.md`,
      );
      expect(console.log).toHaveBeenCalledWith(
        `${dryRun ? "would convert" : "converted"} 1 file(s)`,
      );
      expect(process.exitCode).toBe(1);
      expect(await readFile(join(dir, "blocked.md"), "utf-8")).toBe("# Existing\n");
      expect(await readFile(join(dir, "blocked.mdx"), "utf-8")).toBe("# Source\n");
      if (dryRun) {
        expect(await readFile(join(dir, "good.mdx"), "utf-8")).toBe("<Note>Good.</Note>\n");
        expect(await readdir(dir)).not.toContain("good.md");
      } else {
        expect(await readFile(join(dir, "good.md"), "utf-8")).toContain(
          '{% callout variant="info" %}',
        );
        expect(await readdir(dir)).not.toContain("good.mdx");
      }
    },
  );

  test("reports caught I/O errors and counts each failed file", async () => {
    vi.mocked(runMintlify).mockResolvedValueOnce({
      files: [
        {
          relativePath: "read.mdx",
          changed: false,
          contentChanged: false,
          warnings: [],
          error: "Unable to read file",
        },
        {
          relativePath: "write.mdx",
          changed: false,
          contentChanged: false,
          warnings: [],
          error: "Unable to write file",
        },
      ],
      filesChanged: 0,
      warnings: 0,
      notices: [],
    });

    await runCli();

    expect(console.error).toHaveBeenCalledWith("✗ read.mdx — Unable to read file");
    expect(console.error).toHaveBeenCalledWith("✗ write.mdx — Unable to write file");
    expect(console.error).toHaveBeenCalledWith("✗ 2 file(s) failed");
    expect(process.exitCode).toBe(1);
  });

  test("keeps warning-only and successful runs successful", async () => {
    await writeFile(join(dir, "unsupported.mdx"), '<Icon icon="star" />\n');
    await writeFile(join(dir, "good.mdx"), "<Note>Good.</Note>\n");

    await runCli();

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("unsupported.mdx:1:1"));
    expect(console.log).toHaveBeenCalledWith("✓ converted 1 file(s)");
    expect(console.log).toHaveBeenCalledWith("⚠ 1 warning(s)");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringMatching(/^ℹ Kept .mdx extensions on 1 file\(s\)/),
    );
    expect(process.exitCode).toBeUndefined();
  });

  test.each([false, true])("lists each file's outcome (dry run: %s)", async (dryRun) => {
    await writeFile(join(dir, "converted.mdx"), "<Note>Good.</Note>\n");
    await writeFile(join(dir, "plain.mdx"), "# Plain\n");
    await writeFile(join(dir, "kept.md"), "# Kept\n");
    await writeFile(join(dir, "edited.md"), "<Tip>Edited.</Tip>\n");

    await runCli(dryRun);

    const lines = vi.mocked(console.log).mock.calls.map(([line]) => line);
    expect(lines).toEqual(
      expect.arrayContaining([
        `  ${dryRun ? "would convert" : "converted"} converted.mdx → converted.md`,
        `  ${dryRun ? "would rename" : "renamed"} plain.mdx → plain.md`,
        `  ${dryRun ? "would convert" : "converted"} edited.md`,
        `✓ ${dryRun ? "would convert" : "converted"} 3 file(s)`,
      ]),
    );
    expect(lines.some((line) => String(line).includes("kept.md"))).toBe(false);
  });

  test("passes the package version to brocli", async () => {
    await runCli(true);
    expect(runMock).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ name: "topik-codemod", version: packageJson.version }),
    );
  });

  test("prints only the patch on stdout with --diff and writes nothing", async () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await writeFile(join(dir, "good.mdx"), "<Note>Good.</Note>\n");
    const docsJson = JSON.stringify({ name: "Docs", navigation: { pages: ["good"] } });
    await writeFile(join(dir, "docs.json"), docsJson);
    runMock.mockImplementationOnce(async ([command]) => {
      await command.handler({ dir, dryRun: false, keepExtension: false, diff: true });
    });
    await import("./cli");

    const patch = write.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(patch).toBe(
      [
        "diff --git a/good.mdx b/good.md",
        "rename from good.mdx",
        "rename to good.md",
        "--- a/good.mdx",
        "+++ b/good.md",
        "@@ -1,1 +1,3 @@",
        "-<Note>Good.</Note>",
        '+{% callout variant="info" %}',
        "+Good.",
        "+{% /callout %}",
        "diff --git a/wiki.yaml b/wiki.yaml",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/wiki.yaml",
        "@@ -0,0 +1,4 @@",
        "+id: docs",
        "+title: Docs",
        "+navigation:",
        "+  - good",
        "",
      ].join("\n"),
    );
    expect(console.log).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith("  would convert good.mdx → good.md");
    expect(console.error).toHaveBeenCalledWith("  would write wiki.yaml from docs.json");
    expect(console.error).toHaveBeenCalledWith("✓ would convert 1 file(s)");
    expect(console.error).toHaveBeenCalledWith(MANIFEST_HINT);
    expect(console.error).toHaveBeenCalledWith(PATCH_HINT);
    expect((await readdir(dir)).sort()).toEqual(["docs.json", "good.mdx"]);
    expect(await readFile(join(dir, "good.mdx"), "utf-8")).toBe("<Note>Good.</Note>\n");
    expect(await readFile(join(dir, "docs.json"), "utf-8")).toBe(docsJson);
  });

  test("prints no next-step hints without a patch or a written wiki configuration", async () => {
    await writeFile(join(dir, "good.mdx"), "<Note>Good.</Note>\n");

    await runCli();

    expect(console.log).toHaveBeenCalledWith("✓ converted 1 file(s)");
    expect(console.error).not.toHaveBeenCalledWith(MANIFEST_HINT);
    expect(console.error).not.toHaveBeenCalledWith(PATCH_HINT);
  });

  test("prints no patch hint when --diff finds nothing to change", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await writeFile(join(dir, "plain.md"), "# Plain\n");
    runMock.mockImplementationOnce(async ([command]) => {
      await command.handler({ dir, dryRun: false, keepExtension: false, diff: true });
    });
    await import("./cli");

    expect(console.error).not.toHaveBeenCalledWith(PATCH_HINT);
  });

  test("reports navigation warnings against the Mintlify configuration", async () => {
    await writeFile(join(dir, "good.mdx"), "# Good\n");
    await writeFile(
      join(dir, "docs.json"),
      JSON.stringify({ name: "Docs", navigation: { pages: ["good", "gone"] } }),
    );

    await runCli();

    expect(console.log).toHaveBeenCalledWith("  wrote wiki.yaml from docs.json");
    expect(console.error).toHaveBeenCalledWith(MANIFEST_HINT);
    expect(console.error).not.toHaveBeenCalledWith(PATCH_HINT);
    expect(console.error).toHaveBeenCalledWith(
      '⚠ docs.json — navigation.pages[1]: page "gone" has no .md or .mdx file in the directory; not converted',
    );
    expect(console.log).toHaveBeenCalledWith("⚠ 1 warning(s)");
    expect(process.exitCode).toBeUndefined();
  });

  test("rejects a path that is neither a directory nor a Markdown file", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit");
    }) as never);
    await writeFile(join(dir, "notes.txt"), "text\n");
    runMock.mockImplementationOnce(async ([command]) => {
      await expect(
        command.handler({ dir: join(dir, "notes.txt"), dryRun: false, keepExtension: false }),
      ).rejects.toThrow("exit");
    });
    await import("./cli");

    expect(console.error).toHaveBeenCalledWith("Not a directory or a .md or .mdx file");
    expect(exit).toHaveBeenCalledWith(1);
  });

  test("lists skipped files with their warning count", async () => {
    await writeFile(join(dir, "unsupported.md"), '<Icon icon="star" />\n');

    await runCli(true);

    expect(console.log).toHaveBeenCalledWith("  skipped unsupported.md (1 warning(s))");
  });
});

// A checkout that has not been built skips these. CI always builds, so there a missing
// binary fails them. CI=false or CI=0 does not count as CI.
const inCI = ["true", "1"].includes(process.env.CI ?? "");
describe.skipIf(!existsSync(builtCli) && !inCI)("built topik-codemod binary", () => {
  test.each([["--version"], ["-v"]])("prints the package version for %s", async (flag) => {
    const { stdout } = await execFileAsync(process.execPath, [builtCli, flag]);
    expect(stdout).toBe(`${packageJson.version}\n`);
  });

  test.each([
    [["mintlify", "first.md", "b\u001b[31m\u202e.md"], String.raw`b\u001b[31m\u202e.md`],
    [["c\u001b[31m"], String.raw`c\u001b[31m`],
  ])("escapes the rejected arguments %j", async (args, escaped) => {
    const failure = await execFileAsync(process.execPath, [builtCli, ...args]).then(
      () => undefined,
      (error: { stdout: string; stderr: string }) => error,
    );
    const printed = `${failure?.stdout}${failure?.stderr}`;
    expect(printed).toContain(escaped);
    expect(printed.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Bidi_Control}]/u);
  });
});
