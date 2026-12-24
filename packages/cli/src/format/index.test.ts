import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { formatTopikContent } from "@topik/content";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { PORTABLE_READS_NOTICE } from "../file-safety";
import { discoverFormatTargets, runFormat } from "./index";

const UNFORMATTED = "# Title\n\n- one\n* two\n";
const FORMATTED = "# Title\n\n- one\n\n* two\n";

describe("format command", () => {
  let dir: string;
  let log: string[];
  let errors: string[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "topik-cli-format-"));
    log = [];
    errors = [];
    vi.spyOn(console, "log").mockImplementation((...values) => {
      log.push(values.map(String).join(" "));
    });
    vi.spyOn(console, "error").mockImplementation((...values) => {
      const line = values.map(String).join(" ");
      // Native macOS and Windows runs print the portable-read notice first; it is tested elsewhere.
      if (line !== PORTABLE_READS_NOTICE) errors.push(line);
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  const run = (path: string, check = false) => runFormat(path, { check, fileSafety: "portable" });

  test("uses the content formatter's canonical output", () => {
    expect(formatTopikContent(UNFORMATTED)).toMatchObject({ ok: true, formatted: FORMATTED });
  });

  test("discovers .md and .mdx files, skipping node_modules, dot-directories and links", async () => {
    await mkdir(join(dir, "guide", "deep"), { recursive: true });
    await mkdir(join(dir, "node_modules"));
    await mkdir(join(dir, ".topik"));
    await writeFile(join(dir, "index.md"), FORMATTED);
    await writeFile(join(dir, "guide", "deep", "page.mdx"), FORMATTED);
    await writeFile(join(dir, "wiki.yaml"), "id: w\n");
    await writeFile(join(dir, "node_modules", "skip.md"), UNFORMATTED);
    await writeFile(join(dir, ".topik", "skip.md"), UNFORMATTED);
    await symlink(join(dir, "index.md"), join(dir, "link.md"));
    await symlink(join(dir, "guide"), join(dir, "linked-dir"));

    const targets = await discoverFormatTargets(dir);

    expect(targets.map(({ path, label }) => [path, label])).toEqual([
      ["guide/deep/page.mdx", "guide/deep/page.mdx"],
      ["index.md", "index.md"],
    ]);
    expect(targets.every(({ root }) => root === dir)).toBe(true);
  });

  describe("in a project directory", () => {
    beforeEach(async () => {
      await mkdir(join(dir, "guides", "basics"), { recursive: true });
      await writeFile(
        join(dir, ".topik.yaml"),
        "version: 1\nnamespace: example/docs\nsources:\n" +
          "  - kind: wiki\n    config: wiki.yaml\n" +
          "  - kind: collection\n    config: guides/collection.yaml\n",
      );
      await writeFile(join(dir, "wiki.yaml"), "id: docs\ntitle: Docs\nnavigation: [index]\n");
      await writeFile(
        join(dir, "guides", "collection.yaml"),
        'id: blog\ntitle: Blog\ninclude: ["**/*.md"]\nexclude: ["drafts.md"]\n',
      );
      await writeFile(join(dir, "index.md"), FORMATTED);
      await writeFile(join(dir, "guides", "basics", "setup.md"), FORMATTED);
      // None of these is project content.
      await writeFile(join(dir, "README.md"), "<p align=center>Repository readme</p>\n");
      await writeFile(join(dir, "notes.md"), UNFORMATTED);
      await writeFile(join(dir, "guides", "drafts.md"), UNFORMATTED);
      await writeFile(join(dir, "guides", "CHANGELOG.md"), UNFORMATTED);
    });

    test("formats only the files the project's sources read", async () => {
      expect((await discoverFormatTargets(dir)).map(({ path }) => path)).toEqual([
        "guides/basics/setup.md",
        "index.md",
      ]);

      await runFormat(dir, { check: true, fileSafety: "portable" });
      expect(log).toEqual(["All 2 file(s) are formatted"]);

      await writeFile(join(dir, "guides", "basics", "setup.md"), UNFORMATTED);
      await runFormat(dir, { check: false, fileSafety: "portable" });
      expect(log.slice(1)).toEqual(["guides/basics/setup.md", "Formatted 1 of 2 file(s)"]);
      expect(await readFile(join(dir, "guides", "basics", "setup.md"), "utf8")).toBe(FORMATTED);
      // Markdown outside the sources is left exactly as it was.
      expect(await readFile(join(dir, "notes.md"), "utf8")).toBe(UNFORMATTED);
      expect(await readFile(join(dir, "guides", "drafts.md"), "utf8")).toBe(UNFORMATTED);
      expect(errors).toEqual([]);
    });

    test("still fails on a project page that does not compile cleanly", async () => {
      await writeFile(join(dir, "index.md"), "# Home\n\n<b>raw</b>\n");
      await expect(runFormat(dir, { check: true, fileSafety: "portable" })).rejects.toMatchObject({
        id: "format-failed",
      });
      expect(errors.at(-1)).toBe("1 of 2 file(s) could not be formatted");
    });

    test("a file named as the target is formatted whether or not a source reads it", async () => {
      await runFormat(join(dir, "notes.md"), { check: false, fileSafety: "portable" });
      expect(await readFile(join(dir, "notes.md"), "utf8")).toBe(FORMATTED);
    });

    test("a directory below the project is walked as before", async () => {
      expect((await discoverFormatTargets(join(dir, "guides"))).map(({ path }) => path)).toEqual([
        "CHANGELOG.md",
        "basics/setup.md",
        "drafts.md",
      ]);
    });

    test("fails on a symlinked manifest and leaves other Markdown alone", async () => {
      const readme = "# Readme\n\n- one\n* two\n";
      await writeFile(join(dir, "README.md"), readme);
      await rename(join(dir, ".topik.yaml"), join(dir, "manifest.yaml"));
      await symlink(join(dir, "manifest.yaml"), join(dir, ".topik.yaml"));

      await expect(runFormat(dir, { check: false, fileSafety: "portable" })).rejects.toMatchObject({
        reason: "symbolic-link",
      });

      expect(await readFile(join(dir, "README.md"), "utf8")).toBe(readme);
      expect(log).toEqual([]);
    });

    test("fails with the project error when a configuration is invalid", async () => {
      await writeFile(join(dir, "wiki.yaml"), "id: Not Valid\n");
      await expect(runFormat(dir, { check: true, fileSafety: "portable" })).rejects.toMatchObject({
        id: "config-invalid",
      });
      expect(log).toEqual([]);
    });
  });

  test("rewrites unformatted files in place and keeps their mode", async () => {
    await mkdir(join(dir, "guide"));
    await writeFile(join(dir, "index.md"), FORMATTED);
    await writeFile(join(dir, "guide", "page.md"), UNFORMATTED);
    await chmod(join(dir, "guide", "page.md"), 0o640);

    await expect(run(dir)).resolves.toBeUndefined();

    expect(await readFile(join(dir, "guide", "page.md"), "utf8")).toBe(FORMATTED);
    // Windows has no group or other permission bits: Node reports every writable file as 0o666.
    expect((await stat(join(dir, "guide", "page.md"))).mode & 0o777).toBe(
      process.platform === "win32" ? 0o666 : 0o640,
    );
    expect(await readdir(join(dir, "guide"))).toEqual(["page.md"]);
    expect(log).toEqual(["guide/page.md", "Formatted 1 of 2 file(s)"]);
    expect(errors).toEqual([]);
  });

  test.skipIf(process.platform === "win32")(
    "keeps permission bits the umask would mask",
    async () => {
      await writeFile(join(dir, "page.md"), UNFORMATTED);
      await chmod(join(dir, "page.md"), 0o666);
      const umask = process.umask(0o077);
      try {
        await run(join(dir, "page.md"));
      } finally {
        process.umask(umask);
      }

      expect(await readFile(join(dir, "page.md"), "utf8")).toBe(FORMATTED);
      expect((await stat(join(dir, "page.md"))).mode & 0o777).toBe(0o666);
    },
  );

  test("formats one explicit file and labels it by name", async () => {
    await writeFile(join(dir, "page.md"), UNFORMATTED);

    await run(join(dir, "page.md"));

    expect(await readFile(join(dir, "page.md"), "utf8")).toBe(FORMATTED);
    expect(log).toEqual(["page.md", "Formatted 1 of 1 file(s)"]);
  });

  test("--check lists unformatted files, writes nothing and fails", async () => {
    await writeFile(join(dir, "a.md"), UNFORMATTED);
    await writeFile(join(dir, "b.md"), FORMATTED);

    await expect(run(dir, true)).rejects.toMatchObject({ id: "format-check-failed" });

    expect(await readFile(join(dir, "a.md"), "utf8")).toBe(UNFORMATTED);
    expect(log).toEqual(["a.md"]);
    expect(errors).toEqual(["1 of 2 file(s) need formatting"]);
  });

  test("--check passes when every file is formatted", async () => {
    await writeFile(join(dir, "a.md"), FORMATTED);

    await expect(run(dir, true)).resolves.toBeUndefined();

    expect(log).toEqual(["All 1 file(s) are formatted"]);
  });

  test("reports files that do not compile cleanly and leaves them untouched", async () => {
    const invalid = "# Raw\n\n<div>html</div>\n";
    await writeFile(join(dir, "bad.md"), invalid);
    await writeFile(join(dir, "good.md"), UNFORMATTED);

    await expect(run(dir)).rejects.toMatchObject({ id: "format-failed" });

    expect(await readFile(join(dir, "bad.md"), "utf8")).toBe(invalid);
    expect(await readFile(join(dir, "good.md"), "utf8")).toBe(FORMATTED);
    expect(errors).toEqual([
      "bad.md:3:1 critical node-undefined: This Markdown construct is not supported, such as raw HTML.",
      "1 of 2 file(s) could not be formatted",
    ]);
  });

  test("refuses hard-linked and non-UTF-8 files without changing them", async () => {
    await writeFile(join(dir, "shared.md"), UNFORMATTED);
    await link(join(dir, "shared.md"), join(dir, "other-name.txt"));
    await writeFile(join(dir, "latin1.md"), Buffer.from([0x23, 0x20, 0xe9, 0x0a]));

    await expect(run(dir)).rejects.toMatchObject({ id: "format-failed" });

    expect(await readFile(join(dir, "shared.md"), "utf8")).toBe(UNFORMATTED);
    expect(errors).toEqual([
      "latin1.md: Markdown file could not be read or replaced safely.",
      "shared.md: Markdown file could not be read or replaced safely.",
      "2 of 2 file(s) could not be formatted",
    ]);
  });

  test("keeps machine paths out of its output", async () => {
    await writeFile(join(dir, "page.md"), "# x\n\n<div>html</div>\n");

    await expect(run(join(dir, "page.md"))).rejects.toBeDefined();

    expect([...log, ...errors].join("\n")).not.toContain(dir);
  });

  test.each([
    ["a non-Markdown file", "wiki.yaml", "format-target-unsupported"],
    ["a symbolic link", "link.md", "format-target-unsupported"],
    ["a missing path", "missing", "format-target-access-failed"],
  ])("rejects %s", async (_name, file, id) => {
    await writeFile(join(dir, "wiki.yaml"), "id: w\n");
    await writeFile(join(dir, "page.md"), UNFORMATTED);
    await symlink(join(dir, "page.md"), join(dir, "link.md"));

    await expect(run(join(dir, file))).rejects.toMatchObject({ id });
    expect(await readFile(join(dir, "page.md"), "utf8")).toBe(UNFORMATTED);
  });

  test("reports an empty directory", async () => {
    await run(dir);

    expect(log).toEqual(["No Markdown files found."]);
  });
});
