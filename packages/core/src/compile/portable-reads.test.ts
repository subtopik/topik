import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { createPortableReadSession, readPortableAssetFileInSession } from "../assets/files";
import { compile, lint } from "./index";
import { compileGuides } from "./guide";
import { compileWiki } from "./wiki";
import { CompileError } from "./shared";

// The compiler must never start a process: a repository's own configuration could choose it.
// This sees every import of the module, but not a `require` inside a dependency.
const processes = vi.hoisted(() => ({ started: [] as string[] }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const refuse = (name: string) =>
    function () {
      processes.started.push(name);
      throw new Error(`Unexpected child process: ${name}`);
    };
  const guarded = Object.fromEntries(
    Object.entries(actual)
      .filter(([name]) => name !== "default")
      .map(([name, value]) => [name, typeof value === "function" ? refuse(name) : value]),
  );
  return { ...guarded, default: guarded };
});

const linuxTest = test.skipIf(process.platform !== "linux");
const MANIFEST =
  "version: 1\nnamespace: example/portable\nsources:\n  - kind: collection\n    config: collection.yaml\n";

const roots: string[] = [];
afterEach(async () => {
  expect(processes.started).toEqual([]);
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryDirectory(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function collectionProject(dir: string, pages: number): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, ".topik.yaml"), MANIFEST);
  await writeFile(join(dir, "collection.yaml"), "id: guides\ntitle: Guides\n");
  await writeFile(join(dir, "manual.pdf"), "%PDF-1.4\n%%EOF\n");
  for (let index = 0; index < pages; index++) {
    await writeFile(
      join(dir, `page-${index}.md`),
      `# Page ${index}\n\n[Manual](./manual.pdf) and [again](./manual.pdf)\n`,
    );
  }
}

/** The entries that make Git accept a directory as a repository. */
async function initRepository(dir: string): Promise<void> {
  await mkdir(join(dir, ".git", "objects"), { recursive: true });
  await mkdir(join(dir, ".git", "refs"));
  await writeFile(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
}

describe("projects in a Git checkout", () => {
  test("compile and lint without starting a process, whatever the repository configures", async () => {
    const repository = await temporaryDirectory("topik-git-config-");
    await initRepository(repository);
    await writeFile(
      join(repository, ".git", "config"),
      '[core]\n\tfsmonitor = false\n\tsshCommand = false\n[remote "origin"]\n\tpromisor = true\n',
    );
    for (const dir of [repository, join(repository, "docs")]) {
      await collectionProject(dir, 2);
      for (const run of [compile, lint])
        await expect(run({ dir })).resolves.toMatchObject({ diagnostics: [] });
    }
  });

  test("compile beside an unrelated `git lfs track` pattern", async () => {
    for (const repository of [true, false]) {
      const dir = await temporaryDirectory("topik-lfs-pattern-");
      await collectionProject(dir, 1);
      if (repository) await initRepository(dir);
      await writeFile(
        join(dir, ".gitattributes"),
        "design/**/*.psd filter=lfs diff=lfs merge=lfs -text\n*.[jJ][pP][gG] filter=lfs\n",
      );

      await expect(compile({ dir })).resolves.toMatchObject({ diagnostics: [] });
    }
  });

  test("refuse a file that attributes in or above the project filter", async () => {
    const repository = await temporaryDirectory("topik-lfs-match-");
    await initRepository(repository);
    const dir = join(repository, "docs");
    await collectionProject(dir, 1);
    for (const directory of [repository, dir]) {
      const attributes = join(directory, ".gitattributes");
      await writeFile(attributes, "**/*.yaml filter=lfs\n");
      await expect(compile({ dir })).rejects.toMatchObject({
        id: "config-read-failed",
        location: ".topik.yaml",
        reason: "git-filtered",
      });
      await rm(attributes);
    }
  });

  test("notice attributes above the root that change within a session", async () => {
    const repository = await temporaryDirectory("topik-git-session-");
    await initRepository(repository);
    const root = join(repository, "docs");
    await collectionProject(root, 4);
    const attributes = join(repository, ".gitattributes");
    const session = createPortableReadSession();
    const read = async (path: string) =>
      (await readPortableAssetFileInSession(session, { root, path })).ok;
    expect(await read("page-0.md")).toBe(true);
    await writeFile(attributes, "*.md merge=ours\n");
    expect(await read("page-1.md")).toBe(true);
    // The same size, so only the content tells the two apart where timestamps are coarse.
    await writeFile(attributes, "*.md filter=lfs\n");
    expect(await read("page-2.md")).toBe(false);
    await rm(attributes);
    expect(await read("page-3.md")).toBe(true);
  });

  test("look for optional files whose names attributes filter", async () => {
    const dir = await temporaryDirectory("topik-git-optional-");
    await initRepository(dir);
    await writeFile(join(dir, ".gitattributes"), "*.yaml filter=lfs\n");
    await writeFile(join(dir, "wiki.json"), '{"id":"docs","title":"Docs","navigation":["intro"]}');
    await writeFile(join(dir, "intro.md"), "# Intro\n");
    const { diagnostics, resources } = await compileWiki({ dir });
    expect(diagnostics).toEqual([]);
    // Without its configuration the project would compile to nothing.
    expect(resources).not.toEqual([]);
  });

  test("follow a symlinked ancestor that is retargeted", async () => {
    const standalone = await temporaryDirectory("topik-retarget-standalone-");
    const repository = await temporaryDirectory("topik-retarget-repository-");
    const aliases = await temporaryDirectory("topik-retarget-alias-");
    for (const base of [standalone, repository]) {
      await mkdir(join(base, "docs"));
      await writeFile(join(base, "docs", "hero.png"), "bytes\n");
    }
    await initRepository(repository);
    await writeFile(join(repository, ".gitattributes"), "*.png filter=lfs\n");
    const alias = join(aliases, "current");
    await symlink(standalone, alias, "junction");
    const session = createPortableReadSession();
    const options = { root: join(alias, "docs"), path: "hero.png" };
    expect(await readPortableAssetFileInSession(session, options)).toMatchObject({ ok: true });

    await rm(alias);
    await symlink(repository, alias, "junction");
    expect(await readPortableAssetFileInSession(session, options)).toMatchObject({
      ok: false,
      diagnostics: [{ id: "TOPIK_ASSET_FILE_TYPE_UNSUPPORTED" }],
    });
  });
});

describe("portable read diagnostics", () => {
  linuxTest.each([
    ["executable", async (path: string) => chmod(path, 0o755), "chmod a-x"],
    [
      "symbolic-link",
      async (path: string) => {
        await writeFile(`${path}.target`, MANIFEST);
        await rm(path);
        await symlink(`${path}.target`, path);
      },
      "symbolic link",
    ],
  ] as const)("names the %s cause of an unreadable manifest", async (reason, change, text) => {
    const dir = await temporaryDirectory("topik-read-reason-");
    await collectionProject(dir, 1);
    await change(join(dir, ".topik.yaml"));

    const error = await compile({ dir }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ id: "config-read-failed", location: ".topik.yaml", reason });
    expect((error as Error).message).toMatch(/^Configuration file could not be read safely\. /u);
    expect((error as Error).message).toContain(text);
    expect((error as Error).message).not.toContain(dir);
  });

  linuxTest("accepts a source directory below a symlinked ancestor", async () => {
    const real = await temporaryDirectory("topik-real-ancestor-");
    const aliases = await temporaryDirectory("topik-alias-ancestor-");
    await collectionProject(join(real, "project"), 1);
    await symlink(real, join(aliases, "home"), "dir");

    await expect(compile({ dir: join(aliases, "home", "project") })).resolves.toMatchObject({
      diagnostics: [],
    });
    // A symlinked source directory itself stays refused, with a specific reason.
    await symlink(join(real, "project"), join(aliases, "project"), "dir");
    await expect(compile({ dir: join(aliases, "project") })).rejects.toMatchObject({
      id: "config-read-failed",
      reason: "symbolic-link",
    });
  });

  test("reports a dangling guide symlink as a located diagnostic", async () => {
    const dir = await temporaryDirectory("topik-dangling-guide-");
    await mkdir(join(dir, "guides"));
    await writeFile(join(dir, "guides", "collection.yaml"), "id: guides\ntitle: Guides\n");
    await writeFile(join(dir, "guides", "a.md"), "# A\n");
    await symlink("missing.md", join(dir, "guides", "b.md"));

    const error = await compileGuides({ dir: join(dir, "guides") }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(CompileError);
    expect((error as CompileError).diagnostics).toEqual([
      expect.objectContaining({ id: "guide-not-regular-file", file: "b.md" }),
    ]);
    expect(JSON.stringify((error as CompileError).diagnostics)).not.toContain(dir);
  });

  test("resolves extensionless page links where anchored reads are unavailable", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const dir = await temporaryDirectory("topik-darwin-links-");
    await writeFile(
      join(dir, "wiki.yaml"),
      "id: docs\ntitle: Docs\nnavigation:\n  - a\n  - other\n",
    );
    await writeFile(join(dir, "a.md"), "# A\n\n[Other](./other)\n");
    await writeFile(join(dir, "other.md"), "# Other\n");

    const result = await compileWiki({ dir });
    expect(result.references).toEqual([
      expect.objectContaining({ href: "./other", status: "verified" }),
    ]);
  });

  test.each(["darwin", "win32"] as const)(
    "compiles a project with assets on %s and honours fileSafety",
    async (platform) => {
      vi.spyOn(process, "platform", "get").mockReturnValue(platform);
      const dir = await temporaryDirectory("topik-portable-project-");
      await collectionProject(dir, 2);
      await writeFile(join(dir, "page-0.md"), "# Page 0\n\n[Manual](./manual.pdf)\n");

      const result = await compile({ dir });
      expect(result.resources.filter((resource) => resource.type === "Asset")).toHaveLength(1);
      await expect(compile({ dir, fileSafety: "anchored" })).rejects.toMatchObject({
        id: "config-read-failed",
        location: ".topik.yaml",
        reason: "platform-unsupported",
      });
      // Refused before the manifest is looked for, so a missing manifest cannot mask it.
      const empty = await temporaryDirectory("topik-portable-empty-");
      for (const run of [compile, lint]) {
        await expect(run({ dir: empty, fileSafety: "anchored" })).rejects.toMatchObject({
          id: "config-read-failed",
          location: ".topik.yaml",
          reason: "platform-unsupported",
        });
      }
    },
  );
});

test("a read session reads each file once and gives every stage the same bytes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "topik-session-reads-"));
  try {
    await writeFile(join(dir, "manual.pdf"), "%PDF-1.7\n");
    const session = createPortableReadSession();
    const first = await readPortableAssetFileInSession(session, { root: dir, path: "manual.pdf" });
    await writeFile(join(dir, "manual.pdf"), "%PDF-1.7\nchanged\n");
    const second = await readPortableAssetFileInSession(session, { root: dir, path: "manual.pdf" });
    expect(second).toBe(first);
    const fresh = await readPortableAssetFileInSession(createPortableReadSession(), {
      root: dir,
      path: "manual.pdf",
    });
    expect(fresh).not.toBe(first);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a read that throws is reported to its caller only and is not cached", async () => {
  const dir = await mkdtemp(join(tmpdir(), "topik-session-throw-"));
  try {
    await writeFile(join(dir, "a.txt"), "text\n");
    const session = createPortableReadSession();
    // The session reads the limit for its key first, then the reader does.
    let accesses = 0;
    const options = {
      root: dir,
      path: "a.txt",
      get maxBytes(): number {
        if (++accesses > 1) throw new TypeError("limit unavailable");
        return 1024;
      },
    };
    await expect(readPortableAssetFileInSession(session, options)).rejects.toThrow(TypeError);
    // Let any detached handler settle; an unhandled rejection would fail this test.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.reads.size).toBe(0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
