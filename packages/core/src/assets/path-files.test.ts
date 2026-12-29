import { execFile } from "node:child_process";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vite-plus/test";
import {
  TOPIK_PATH_V1_DESCRIPTOR,
  computeTopikPathCollisionKey,
  readPortableAssetFile,
  validatePortableAssetFile,
  validateTopikPath,
  validateTopikPathSet,
  type PortableAssetFileDescriptor,
} from "./index";
import {
  classifyPortableNavigationPath,
  readPortableAssetFileWithReadHookForTest,
  readPortableAssetFileWithTraversalHookForTest,
  withIsolatedSourceRoot,
} from "./files";

const PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000000500010d0a2db40000000049454e44ae426082",
  "hex",
);
const execFileAsync = promisify(execFile);
const UNICODE_17_NEW_MARKS = [
  ...codePointRange(0x1acf, 0x1add),
  ...codePointRange(0x1ae0, 0x1aeb),
  ...codePointRange(0x10efa, 0x10efb),
  ...codePointRange(0x11b60, 0x11b67),
  0x1e6e3,
  0x1e6e6,
  ...codePointRange(0x1e6ee, 0x1e6ef),
  0x1e6f5,
];

function file(overrides: Partial<PortableAssetFileDescriptor> = {}): PortableAssetFileDescriptor {
  return {
    path: "assets/hero.png",
    type: "regular",
    mode: "100644",
    bytes: PNG_BYTES,
    linkCount: 1,
    ...overrides,
  };
}

describe("topik-path-v1 boundaries", () => {
  test("uses deterministic Unicode 17 semantics on every supported Node runtime", () => {
    expect(validateTopikPath("docs/readme.md")).toMatchObject({ ok: true });
    expect(validateTopikPath("caf\u00e9.md")).toMatchObject({ ok: true });
    expect(validateTopikPath("cafe\u0301.md")).toMatchObject({
      ok: false,
      diagnostics: [{ reason: "not_nfc" }],
    });

    // U+10940 SIDETIC LETTER N01 was assigned in Unicode 17 and is Cn in Unicode 16.
    expect(validateTopikPath("\u{10940}.md")).toMatchObject({ ok: true });
    // U+A7F1 MODIFIER LETTER CAPITAL S was assigned in Unicode 17 with NFKC_CF=s.
    expect(computeTopikPathCollisionKey("\ua7f1.md")).toMatchObject({
      ok: true,
      value: "s.md",
    });
    expect(validateTopikPath("\u{1095a}.md")).toMatchObject({
      ok: false,
      diagnostics: [{ reason: "forbidden_character" }],
    });
  });

  test("rejects every Unicode 17 normalization-sensitive mark on every runtime", () => {
    expect(UNICODE_17_NEW_MARKS).toHaveLength(42);
    for (const codePoint of UNICODE_17_NEW_MARKS) {
      const mark = String.fromCodePoint(codePoint);
      for (const path of [`a${mark}\u0315.png`, `a\u0315${mark}.png`, `${mark}.png`]) {
        expect(validateTopikPath(path), `U+${codePoint.toString(16)}`).toMatchObject({
          ok: false,
          diagnostics: [{ reason: "forbidden_character" }],
        });
      }
    }
  });

  test("rejects both orderings at the Unicode 16/17 NFC boundary", () => {
    expect(validateTopikPath("a\u{1acf}\u0315.png")).toMatchObject({
      ok: false,
      diagnostics: [{ reason: "forbidden_character" }],
    });
    expect(validateTopikPath("a\u0315\u{1acf}.png")).toMatchObject({
      ok: false,
      diagnostics: [{ reason: "forbidden_character" }],
    });
  });

  test("pins Unicode collision semantics while preserving accepted NFC spelling", () => {
    expect(TOPIK_PATH_V1_DESCRIPTOR.unicodeVersion).toBe("17.0.0");
    expect(validateTopikPath("Café/Photo.png")).toMatchObject({
      ok: true,
      value: { path: "Café/Photo.png" },
    });
    expect(validateTopikPath("Cafe\u0301/Photo.png")).toMatchObject({
      ok: false,
      diagnostics: [{ reason: "not_nfc" }],
    });
    expect(computeTopikPathCollisionKey("Straße.png")).toMatchObject({
      ok: true,
      value: "strasse.png",
    });
    expect(validateTopikPathSet(["Straße.png", "STRASSE.png"])).toMatchObject({
      ok: false,
      diagnostics: [{ id: "TOPIK_ASSET_PATH_COLLISION" }],
    });
    expect(validateTopikPathSet(["a", "a/b"])).toMatchObject({ ok: false });
    const repeated = validateTopikPathSet(["A.txt", "a.txt", "a.txt"]);
    expect(repeated.ok).toBe(false);
    expect(repeated.diagnostics).toEqual([
      expect.objectContaining({ id: "TOPIK_ASSET_PATH_COLLISION", location: { path: "a.txt" } }),
    ]);
  });

  test.each([
    ["absolute", "/a.png", "absolute"],
    ["traversal", "../a.png", "dot_segment"],
    ["encoded alias", "a%2Fb.png", "forbidden_character"],
    ["slash alias", "a∕b.png", "separator_alias"],
    ["Git control", ".Git/config", "reserved_name"],
    ["DOS name", "CON.txt", "reserved_name"],
    ["DOS name before a spaced extension", "CON .txt", "reserved_name"],
    ["DOS name before a spaced double extension", "lpt1  .tar.gz", "reserved_name"],
    ["trailing dot", "file.", "forbidden_character"],
    ["control", "a\u0000b", "forbidden_character"],
    ["bidi", "a\u202eb", "forbidden_character"],
  ])("rejects %s paths", (_name, path, reason) => {
    expect(validateTopikPath(path)).toMatchObject({ ok: false, diagnostics: [{ reason }] });
  });

  test("enforces component, count, and bound-path maxima without caller weakening", () => {
    expect(validateTopikPath("a".repeat(255))).toMatchObject({ ok: true });
    expect(validateTopikPath("a".repeat(256))).toMatchObject({ ok: false });
    expect(validateTopikPath(Array.from({ length: 64 }, () => "a").join("/"))).toMatchObject({
      ok: true,
    });
    expect(validateTopikPath(Array.from({ length: 65 }, () => "a").join("/"))).toMatchObject({
      ok: false,
    });
    expect(validateTopikPath("asset.bin", { bindingRoot: "b".repeat(760) })).toMatchObject({
      ok: false,
    });
    expect(
      validateTopikPath("a".repeat(256), {
        capabilities: { maxComponentUtf8Bytes: 10_000 },
      }),
    ).toMatchObject({ ok: false });
  });
});

function codePointRange(start: number, end: number): number[] {
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

describe("portable file descriptor boundaries", () => {
  test.each([
    ["symlink", { type: "symlink" }],
    ["hard link", { type: "hardlink" }],
    ["gitlink", { type: "gitlink", mode: "160000" }],
    ["device", { type: "device" }],
    ["executable", { mode: "100755" }],
    ["alternate stream", { hasAlternateDataStream: true }],
    ["LFS filter", { contentFilter: "lfs" }],
    ["custom filter", { contentFilter: "custom" }],
    ["working-tree encoding", { workingTreeEncoding: "utf-16" }],
  ])("rejects %s descriptors", (_name, overrides) => {
    expect(validatePortableAssetFile(file(overrides as never))).toMatchObject({
      ok: false,
      diagnostics: [{ id: "TOPIK_ASSET_FILE_TYPE_UNSUPPORTED" }],
    });
  });

  test("rejects LFS pointer bytes and enforces source-specific modes", () => {
    const pointer = new TextEncoder().encode(
      `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 1\n`,
    );
    expect(validatePortableAssetFile(file({ bytes: pointer }))).toMatchObject({ ok: false });
    expect(validatePortableAssetFile(file({ source: "git", mode: "100644" }))).toMatchObject({
      ok: true,
    });
    expect(validatePortableAssetFile(file({ source: "archive", mode: "0644" }))).toMatchObject({
      ok: true,
    });
    expect(validatePortableAssetFile(file({ source: "git", mode: "0644" }))).toMatchObject({
      ok: false,
    });
  });

  const oid = `oid sha256:${"4d7a".repeat(16)}`;
  test.each([
    ["a current pointer", `version https://git-lfs.github.com/spec/v1\n${oid}\nsize 12345\n`],
    ["a CRLF pointer", `version https://git-lfs.github.com/spec/v1\r\n${oid}\r\nsize 1\r\n`],
    ["a legacy hawser pointer", `version https://hawser.github.com/spec/v1\n${oid}\nsize 1\n`],
    ["a legacy git-media pointer", `version http://git-media.io/v/2\n${oid}\nsize 1\n`],
    [
      "a pointer with extensions",
      `version https://git-lfs.github.com/spec/v1\next-0-foo sha256:${"0".repeat(64)}\n${oid}\nsize 1\n`,
    ],
    ["a truncated pointer", "version https://git-lfs.github.com/spec/v1\noid sha256:4d7a"],
    [
      "a pointer with surrounding whitespace",
      `\n version https://git-lfs.github.com/spec/v1 \n${oid}\n`,
    ],
  ])("rejects %s", (_name, source) => {
    expect(
      validatePortableAssetFile(file({ bytes: new TextEncoder().encode(source) })),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          id: "TOPIK_ASSET_FILE_TYPE_UNSUPPORTED",
          message: "Git LFS pointers and near-miss signatures are not portable bytes",
        },
      ],
    });
  });

  test.each([
    ["a namespace mentioning git-lfs", "version: 1\nnamespace: acme/git-lfs-docs\n"],
    ["prose about git-lfs", "Install git-lfs first, then run git lfs pull.\n"],
    ["prose about git-media", "git-media was the predecessor of Git LFS.\n"],
    ["a quoted pointer", `Example:\nversion https://git-lfs.github.com/spec/v1\n${oid}\nsize 1\n`],
    ["an oid line in a checksum list", `${oid}\nsize 1\n`],
    [
      "a large document that starts like a pointer",
      `version https://git-lfs.github.com/spec/v1\n${oid}\nsize 1\n${"#".repeat(1024)}`,
    ],
  ])("accepts %s", (_name, source) => {
    expect(
      validatePortableAssetFile(file({ bytes: new TextEncoder().encode(source) })),
    ).toMatchObject({ ok: true });
  });
});

describe("descriptor-anchored filesystem reads", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  test("accepts a stable file and rejects link, executable, and root-link inputs", async () => {
    const parent = await mkdtemp(join(tmpdir(), "topik-file-matrix-"));
    roots.push(parent);
    const root = join(parent, "root");
    await mkdir(join(root, "assets"), { recursive: true });
    await writeFile(join(root, "assets", "hero.png"), PNG_BYTES, { mode: 0o644 });
    expect(await readPortableAssetFile({ root, path: "assets/hero.png" })).toMatchObject({
      ok: true,
    });

    await symlink("assets", join(root, "linked"));
    expect(await readPortableAssetFile({ root, path: "linked/hero.png" })).toMatchObject({
      ok: false,
    });
    await link(join(root, "assets", "hero.png"), join(root, "assets", "copy.png"));
    expect(await readPortableAssetFile({ root, path: "assets/copy.png" })).toMatchObject({
      ok: false,
    });
    await writeFile(join(root, "executable"), "#!/bin/sh\n", { mode: 0o755 });
    expect(await readPortableAssetFile({ root, path: "executable" })).toMatchObject({ ok: false });
    await symlink(root, join(parent, "root-link"), "dir");
    expect(
      await readPortableAssetFile({ root: join(parent, "root-link"), path: "assets/hero.png" }),
    ).toMatchObject({ ok: false });
  });

  test("explains each unsafe filesystem file condition separately", async () => {
    const root = await mkdtemp(join(tmpdir(), "topik-file-reasons-"));
    roots.push(root);
    const reason = async (path: string, maxBytes?: number) => {
      const result = await readPortableAssetFile({ root, path, maxBytes });
      expect(result).toMatchObject({
        ok: false,
        diagnostics: [{ id: "TOPIK_ASSET_FILE_TYPE_UNSUPPORTED" }],
      });
      return result.diagnostics[0]?.message;
    };

    await writeFile(join(root, "source.bin"), "bytes\n");
    await link(join(root, "source.bin"), join(root, "linked.bin"));
    expect(await reason("linked.bin")).toBe(
      "Hard-linked files cannot be read; replace the link with a copy",
    );
    await writeFile(join(root, "tool"), "#!/bin/sh\n", { mode: 0o755 });
    expect(await reason("tool")).toBe(
      "Executable files cannot be read; clear the executable permission bits",
    );
    await writeFile(join(root, "large.bin"), "0123456789");
    expect(await reason("large.bin", 4)).toBe("File exceeds the read size limit");
    if (process.platform !== "win32") {
      await promisify(execFile)("mkfifo", [join(root, "pipe")]);
      expect(await reason("pipe")).toBe(
        "Only regular files can be read; found a special filesystem entry",
      );
    }
    await writeFile(join(root, "sparse.bin"), "");
    await truncate(join(root, "sparse.bin"), 1024 * 1024);
    const sparse = await stat(join(root, "sparse.bin"));
    if (sparse.blocks * 512 < sparse.size) {
      expect(await reason("sparse.bin")).toBe(
        "Sparse or filesystem-compressed files cannot be read; rewrite the file without holes",
      );
    }
  });

  test.skipIf(process.platform !== "linux")(
    "rejects an unindexed nested Git worktree boundary",
    async () => {
      const parent = await mkdtemp(join(tmpdir(), "topik-nested-worktree-"));
      roots.push(parent);
      const root = join(parent, "root");
      const nested = join(root, "vendor", "module");
      await createGitRepository(root);
      await createGitRepository(nested);
      await writeFile(join(nested, "hero.png"), PNG_BYTES);

      expect(await readPortableAssetFile({ root, path: "vendor/module/hero.png" })).toMatchObject({
        ok: false,
        diagnostics: [{ id: "TOPIK_ASSET_FILE_TYPE_UNSUPPORTED" }],
      });
    },
  );

  test.each([
    ["LFS", "*.png filter=lfs\n"],
    ["custom filter", "hero.png filter=custom\n"],
    ["working-tree encoding", "*.png working-tree-encoding=UTF-16\n"],
    ["character class", "[h]ero.png filter=lfs\n"],
    ["recursive pattern", "**/*.png filter=lfs\n"],
  ])("rejects an effective %s", async (_name, attributes) => {
    const root = await mkdtemp(join(tmpdir(), "topik-attributes-"));
    roots.push(root);
    await writeFile(join(root, ".gitattributes"), attributes);
    await writeFile(join(root, "hero.png"), PNG_BYTES);
    expect(await readPortableAssetFile({ root, path: "hero.png" })).toMatchObject({
      ok: false,
      diagnostics: [{ id: "TOPIK_ASSET_FILE_TYPE_UNSUPPORTED" }],
    });
  });

  test.each([
    [
      "recursive LFS track",
      "design/**/*.png filter=lfs diff=lfs merge=lfs -text\n",
      "design/a/b/hero.png",
    ],
    ["middle double star", "design/**/hero.png filter=lfs\n", "design/hero.png"],
    ["character class", "[h]ero.png filter=lfs\n", "hero.png"],
    ["escaped pattern", "hero\\.png filter=lfs\n", "hero.png"],
    ["quoted pattern", '"hero.png" filter=lfs\n', "hero.png"],
    ["filtering macro", "[attr]stored filter=lfs\n*.png stored\n", "hero.png"],
    ["macro defined after use", "*.png stored\n[attr]stored filter=lfs\n", "hero.png"],
    [
      "macro chain defined after use",
      "*.png outer\n[attr]outer inner\n[attr]inner filter=lfs\n",
      "hero.png",
    ],
    ["quoted supplementary-plane pattern", '"\u{1F4F7}.png" filter=lfs\n', "\u{1F4F7}.png"],
    ["POSIX character class", "[[:alpha:]]ero.png filter=lfs\n", "hero.png"],
  ])("rejects a %s that can match the file", async (_name, attributes, path) => {
    const root = await mkdtemp(join(tmpdir(), "topik-attribute-match-"));
    roots.push(root);
    await mkdir(join(root, ...path.split("/").slice(0, -1)), { recursive: true });
    await writeFile(join(root, ".gitattributes"), attributes);
    await writeFile(join(root, ...path.split("/")), PNG_BYTES);
    expect(await readPortableAssetFile({ root, path })).toMatchObject({
      ok: false,
      diagnostics: [{ id: "TOPIK_ASSET_FILE_TYPE_UNSUPPORTED" }],
    });
  });

  test.each([
    ["recursive LFS track", "design/**/*.psd filter=lfs diff=lfs merge=lfs -text\n"],
    ["character class", "[a-z]*.psd filter=lfs\n"],
    ["escaped pattern", "art\\.png filter=lfs\n"],
    ["quoted pattern", '"other file.png" filter=lfs\n'],
    ["negative pattern", "!hero.png filter=lfs\n"],
    ["filtering macro", "[attr]stored filter=lfs\n*.psd stored\n"],
    ["POSIX character class", "[[:alpha:]]ero.psd filter=lfs\n"],
  ])("ignores a %s that cannot match the file", async (_name, attributes) => {
    const root = await mkdtemp(join(tmpdir(), "topik-attribute-unrelated-"));
    roots.push(root);
    await writeFile(join(root, ".gitattributes"), attributes);
    await writeFile(join(root, "hero.png"), PNG_BYTES);
    expect(await readPortableAssetFile({ root, path: "hero.png" })).toMatchObject({ ok: true });
  });

  test("matches many-wildcard patterns against long names in bounded time", async () => {
    const root = await mkdtemp(join(tmpdir(), "topik-attribute-wildcards-"));
    roots.push(root);
    const name = `${"a".repeat(200)}.png`;
    await writeFile(join(root, ".gitattributes"), `${"*a".repeat(8)}*b.png filter=lfs\n`);
    await writeFile(join(root, name), PNG_BYTES);
    const started = performance.now();
    expect(await readPortableAssetFile({ root, path: name })).toMatchObject({ ok: true });
    expect(performance.now() - started).toBeLessThan(1000);
  }, 20_000);

  test.each([
    ["unset", "hero.png -filter -working-tree-encoding\n"],
    ["nested unset", "*.png filter=lfs\nhero.png -filter\n"],
  ])("accepts %s filter attributes, which leave the bytes as stored", async (_name, attributes) => {
    const root = await mkdtemp(join(tmpdir(), "topik-attributes-"));
    roots.push(root);
    await writeFile(join(root, ".gitattributes"), attributes);
    await writeFile(join(root, "hero.png"), PNG_BYTES);
    expect(await readPortableAssetFile({ root, path: "hero.png" })).toMatchObject({ ok: true });
  });

  test("accepts explicit nested resets to unspecified", async () => {
    const root = await mkdtemp(join(tmpdir(), "topik-attribute-reset-"));
    roots.push(root);
    await mkdir(join(root, "assets"));
    await writeFile(
      join(root, ".gitattributes"),
      "*.png filter=custom working-tree-encoding=UTF-16\n",
    );
    await writeFile(
      join(root, "assets", ".gitattributes"),
      "hero.png !filter !working-tree-encoding\n",
    );
    await writeFile(join(root, "assets", "hero.png"), PNG_BYTES);
    expect(await readPortableAssetFile({ root, path: "assets/hero.png" })).toMatchObject({
      ok: true,
    });
  });

  test("keeps a directory whose name starts with .. inside its isolated root", async () => {
    const repository = await mkdtemp(join(tmpdir(), "topik-isolated-root-"));
    roots.push(repository);
    await createMinimalWorktree(repository);
    await writeFile(join(repository, ".gitattributes"), "*.bin filter=lfs\n");
    const scratch = join(repository, "scratch");
    const root = join(scratch, "..docs");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "file.bin"), "bytes");

    // The repository above applies until the scratch tree is isolated from it.
    expect(await readPortableAssetFile({ root, path: "file.bin" })).toMatchObject({ ok: false });
    expect(
      await withIsolatedSourceRoot(scratch, () =>
        readPortableAssetFile({ root, path: "file.bin" }),
      ),
    ).toMatchObject({ ok: true });
    // A sibling of the isolated root is outside it, whatever its name starts with.
    const sibling = join(scratch, "..docs-other");
    await mkdir(sibling);
    expect(
      await withIsolatedSourceRoot(sibling, () =>
        readPortableAssetFile({ root, path: "file.bin" }),
      ),
    ).toMatchObject({ ok: false });
  });

  test("scopes isolated roots to the active async context across concurrent and nested calls", async () => {
    const repository = await mkdtemp(join(tmpdir(), "topik-isolated-scope-"));
    roots.push(repository);
    await createMinimalWorktree(repository);
    await writeFile(join(repository, ".gitattributes"), "*.bin filter=lfs\n");
    const scratchA = join(repository, "scratch-a");
    const scratchB = join(repository, "scratch-b");
    await mkdir(scratchA, { recursive: true });
    await mkdir(scratchB, { recursive: true });
    await writeFile(join(scratchA, "file.bin"), "bytes");
    await writeFile(join(scratchB, "file.bin"), "bytes");

    let releaseFirst!: () => void;
    const firstEntered = new Promise<void>((resolveEntered) => {
      releaseFirst = resolveEntered;
    });
    let allowFirstExit!: () => void;
    const firstExitGate = new Promise<void>((resolveExit) => {
      allowFirstExit = resolveExit;
    });

    // An active isolated scope must not bypass Git checks for an unrelated concurrent reader.
    const isolatedRead = withIsolatedSourceRoot(scratchA, async () => {
      releaseFirst();
      await firstExitGate;
      return await readPortableAssetFile({ root: scratchA, path: "file.bin" });
    });
    await firstEntered;
    const outsideRead = await readPortableAssetFile({ root: scratchA, path: "file.bin" });
    allowFirstExit();
    expect(outsideRead).toMatchObject({ ok: false });
    expect(await isolatedRead).toMatchObject({ ok: true });

    // Two overlapping scopes on the same root must not clear each other on exit.
    let signalSecondEntered!: () => void;
    const secondEntered = new Promise<void>((resolveEntered) => {
      signalSecondEntered = resolveEntered;
    });
    let allowSecondRead!: () => void;
    const secondReadGate = new Promise<void>((resolveRead) => {
      allowSecondRead = resolveRead;
    });
    const overlappingSecond = withIsolatedSourceRoot(scratchA, async () => {
      signalSecondEntered();
      await secondReadGate;
      return await readPortableAssetFile({ root: scratchA, path: "file.bin" });
    });
    await secondEntered;
    expect(
      await withIsolatedSourceRoot(scratchA, () =>
        readPortableAssetFile({ root: scratchA, path: "file.bin" }),
      ),
    ).toMatchObject({ ok: true });
    allowSecondRead();
    expect(await overlappingSecond).toMatchObject({ ok: true });

    // Nested scopes preserve the outer isolated root alongside the inner one.
    expect(
      await withIsolatedSourceRoot(scratchA, () =>
        withIsolatedSourceRoot(scratchB, async () => ({
          a: await readPortableAssetFile({ root: scratchA, path: "file.bin" }),
          b: await readPortableAssetFile({ root: scratchB, path: "file.bin" }),
        })),
      ),
    ).toMatchObject({ a: { ok: true }, b: { ok: true } });
  });

  describe("attributes above the root", () => {
    /** A repository with its root in `site/docs`, and `read` for a file in that root. */
    async function nestedRoot() {
      const repository = await mkdtemp(join(tmpdir(), "topik-ancestor-attributes-"));
      roots.push(repository);
      const root = join(repository, "site", "docs");
      await mkdir(join(root, "img"), { recursive: true });
      await writeFile(join(root, "img", "hero.png"), PNG_BYTES);
      const attributes = (directory: string, text: string) =>
        writeFile(join(repository, directory, ".gitattributes"), text);
      const read = async () => (await readPortableAssetFile({ root, path: "img/hero.png" })).ok;
      return { repository, root, attributes, read };
    }

    test.each([
      ["*.png filter=lfs", false],
      ["*.png working-tree-encoding=UTF-16", false],
      ["site/docs/img/*.png filter=lfs", false],
      ["/site/**/hero.png filter=lfs", false],
      ["*.[pP][nN][gG] filter=lfs", false],
      ["[attr]stored filter=lfs\n*.png stored", false],
      ["/*.png filter=lfs", true],
      ["docs/img/*.png filter=lfs", true],
      ["*.psd filter=lfs", true],
      ["* text=auto\n*.png binary", true],
    ])("applies %j relative to the repository", async (rule, ok) => {
      const { repository, attributes, read } = await nestedRoot();
      await attributes(".", `${rule}\n`);
      // Without a repository, files above the root say nothing about it.
      expect(await read()).toBe(true);
      await createMinimalWorktree(repository);
      expect(await read()).toBe(ok);
    });

    test("lets the deepest file decide", async () => {
      const { repository, attributes, read } = await nestedRoot();
      await createMinimalWorktree(repository);
      await attributes(".", "*.png filter=lfs\n");
      for (const directory of ["site", "site/docs", "site/docs/img"]) {
        await attributes(directory, "*.png -filter\n");
        expect(await read()).toBe(true);
        await attributes(directory, "*.png filter=lfs\n");
        expect(await read()).toBe(false);
      }
    });

    test("accepts macro definitions only at the top of the repository, as Git does", async () => {
      const { repository, attributes, read } = await nestedRoot();
      await createMinimalWorktree(repository);
      await attributes("site/docs", "[attr]stored filter=lfs\n*.png stored\n");
      expect(await read()).toBe(true);
      await attributes(".", "[attr]stored filter=lfs\n");
      expect(await read()).toBe(false);
    });

    test("starts at the nearest repository that Git would accept", async () => {
      const { repository, attributes, read } = await nestedRoot();
      await createMinimalWorktree(repository);
      await attributes(".", "*.png filter=lfs\n");
      // Git walks past a `.git` directory that is not a repository.
      const marker = join(repository, "site", ".git");
      await mkdir(marker);
      await writeFile(join(marker, "HEAD"), "ref: refs/heads/main\n");
      expect(await read()).toBe(false);
      await mkdir(join(marker, "objects"));
      await mkdir(join(marker, "refs"));
      for (const head of [
        "",
        "REF: refs/heads/main\n",
        "ref: elsewhere\n",
        "ref:\u00a0refs/heads/main\n",
        `ref:${" ".repeat(251)}refs/heads/main\n`,
      ]) {
        await writeFile(join(marker, "HEAD"), head);
        expect(await read()).toBe(false);
      }
      await writeFile(join(marker, "HEAD"), "ref: refs/heads/main\n");
      expect(await read()).toBe(true);
      // Objects and refs may live in a shared directory.
      await rm(join(marker, "objects"), { recursive: true });
      await rm(join(marker, "refs"), { recursive: true });
      expect(await read()).toBe(false);
      await writeFile(join(marker, "commondir"), "../../.git\n");
      expect(await read()).toBe(true);
      // The shared directory is relative to the real one, not to a link to it.
      const linked = join(repository, "deep", "er", "git");
      await mkdir(linked, { recursive: true });
      await writeFile(join(linked, "HEAD"), "ref: refs/heads/main\n");
      await writeFile(join(linked, "commondir"), "../../../.git\n");
      await rm(marker, { recursive: true });
      await symlink(linked, marker, "junction");
      expect(await read()).toBe(true);
      // A linked worktree or a submodule is a checkout of its own.
      await rm(marker, { recursive: true });
      await writeFile(marker, "gitdir: ../elsewhere\n");
      expect(await read()).toBe(true);
    });

    test("reads a root that is itself a linked worktree or submodule", async () => {
      const { repository, root, attributes, read } = await nestedRoot();
      await createMinimalWorktree(repository);
      await attributes(".", "*.png filter=lfs\n");
      await writeFile(join(root, ".git"), "gitdir: ../../.git/modules/docs\n");
      expect(await read()).toBe(true);
      await attributes("site/docs", "*.png filter=lfs\n");
      expect(await read()).toBe(false);
    });

    test.skipIf(process.platform === "win32")(
      "skips a file above the root that cannot be read safely",
      { timeout: 10_000 },
      async () => {
        const { repository, attributes, read } = await nestedRoot();
        await createMinimalWorktree(repository);
        const path = join(repository, ".gitattributes");
        const rule = "*.png filter=lfs\n";
        await writeFile(join(repository, "rules"), rule);
        await symlink("rules", path);
        expect(await read()).toBe(true);
        await rm(path);
        await execFileAsync("mkfifo", [path]);
        expect(await read()).toBe(true);
        await rm(path);
        await attributes(".", rule + "#".repeat(128 * 1024));
        expect(await read()).toBe(true);
        // Git reads other encodings line by line, so a stray byte hides nothing.
        await writeFile(path, Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.from(rule)]));
        expect(await read()).toBe(false);
      },
    );
  });

  test("matches bracket expressions and escapes as Git does", async () => {
    const root = await mkdtemp(join(tmpdir(), "topik-attribute-brackets-"));
    roots.push(root);
    for (const name of ["a.png", "wiki.yaml", "a-b", "é"]) await writeFile(join(root, name), "x");
    for (const [pattern, name, matches] of [
      ["*.[jJ][pP][gG]", "wiki.yaml", false],
      ["*.[pP][nN][gG]", "a.png", true],
      ["[!a]*", "a.png", false],
      ["[!a]*", "wiki.yaml", true],
      ["[^b-z].png", "a.png", true],
      ["[z-a].png", "a.png", false],
      ["a[]-]b", "a-b", true],
      ["a[a-]b", "a-b", true],
      ["[[:alpha:]].png", "a.png", true],
      ["[[:digit:]].png", "a.png", false],
      ["[[:unknown:]].png", "a.png", false],
      ["[a.png", "a.png", false],
      ["\\a.png", "a.png", true],
      ["a\\*", "a.png", false],
      // Brackets match one byte, so a two-byte character needs two.
      ["[é]", "é", false],
      ["[é][é]", "é", true],
    ] as const) {
      await writeFile(join(root, ".gitattributes"), `${pattern} filter=lfs\n`);
      const result = await readPortableAssetFile({ root, path: name });
      expect(result.ok, `${pattern} ${name}`).toBe(!matches);
    }
  });

  test.skipIf(process.platform !== "linux")(
    "stays anchored when an opened directory is replaced by a symlink",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "topik-race-root-"));
      const outside = await mkdtemp(join(tmpdir(), "topik-race-outside-"));
      roots.push(root, outside);
      await mkdir(join(root, "assets"));
      await writeFile(join(root, "assets", "hero.png"), PNG_BYTES);
      await writeFile(join(outside, "hero.png"), "outside");
      let swapped = false;

      const result = await readPortableAssetFileWithTraversalHookForTest(
        { root, path: "assets/hero.png" },
        async (components) => {
          if (swapped || components.join("/") !== "assets") return;
          swapped = true;
          await rename(join(root, "assets"), join(root, "assets-original"));
          await symlink(outside, join(root, "assets"));
        },
      );

      expect(swapped).toBe(true);
      expect(result).toMatchObject({ ok: true });
      if (result.ok) expect(result.value.bytes).toEqual(PNG_BYTES);
    },
  );

  test.skipIf(process.platform !== "linux")(
    "rejects a hardlink created and removed after the file bytes are read",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "topik-hardlink-race-"));
      roots.push(root);
      const source = join(root, "hero.png");
      const hardlink = join(root, "transient-hardlink.png");
      await writeFile(source, PNG_BYTES);

      const result = await readPortableAssetFileWithReadHookForTest(
        { root, path: "hero.png" },
        async () => {
          await link(source, hardlink);
          await rm(hardlink);
        },
      );

      expect(result).toMatchObject({
        ok: false,
        diagnostics: [{ id: "TOPIK_ASSET_FILE_TYPE_UNSUPPORTED" }],
      });
      await expect(lstat(hardlink)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  test.skipIf(process.platform !== "linux")(
    "rejects byte mutation even when the original mtime is restored",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "topik-byte-race-"));
      roots.push(root);
      const source = join(root, "hero.png");
      await writeFile(source, PNG_BYTES);
      const original = await lstat(source);
      const changed = Buffer.from(PNG_BYTES);
      changed[changed.byteLength - 1] ^= 0xff;

      const result = await readPortableAssetFileWithReadHookForTest(
        { root, path: "hero.png" },
        async () => {
          await writeFile(source, changed);
          await utimes(source, original.atime, original.mtime);
        },
      );

      expect(result).toMatchObject({
        ok: false,
        diagnostics: [{ id: "TOPIK_ASSET_FILE_TYPE_UNSUPPORTED" }],
      });
    },
  );

  test("rejects a project directory replaced after the bytes are read", async () => {
    const parent = await mkdtemp(join(tmpdir(), "topik-root-race-"));
    roots.push(parent);
    const root = join(parent, "project");
    for (const directory of [root, join(parent, "next")]) {
      await mkdir(directory);
      await writeFile(join(directory, "hero.png"), PNG_BYTES);
    }
    // Windows does not rename a directory that holds an open file.
    if (process.platform === "win32") return;
    const result = await readPortableAssetFileWithReadHookForTest(
      { root, path: "hero.png" },
      async () => {
        await rename(root, join(parent, "previous"));
        await rename(join(parent, "next"), root);
      },
    );
    expect(result.ok).toBe(false);
  });

  test.skipIf(process.platform !== "linux")(
    "rejects a filter introduced while the directories are opened",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "topik-attribute-race-"));
      roots.push(root);
      await mkdir(join(root, "assets"));
      await writeFile(join(root, "assets", "hero.png"), PNG_BYTES);
      const result = await readPortableAssetFileWithTraversalHookForTest(
        { root, path: "assets/hero.png" },
        () => writeFile(join(root, "assets", ".gitattributes"), "*.png filter=lfs\n"),
      );
      expect(result.ok).toBe(false);
    },
  );

  test.skipIf(process.platform !== "linux")(
    "rejects a nested Git boundary introduced after the bytes are read",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "topik-git-boundary-race-"));
      roots.push(root);
      await mkdir(join(root, "assets"));
      await writeFile(join(root, "assets", "hero.png"), PNG_BYTES);

      const result = await readPortableAssetFileWithReadHookForTest(
        { root, path: "assets/hero.png" },
        async () => {
          await mkdir(join(root, "assets", ".git"));
        },
      );

      expect(result).toMatchObject({
        ok: false,
        diagnostics: [{ id: "TOPIK_ASSET_FILE_TYPE_UNSUPPORTED" }],
      });
    },
  );
});

test.skipIf(process.platform === "win32")(
  "refuses a symbolic root however its path is spelled",
  async () => {
    const parent = await mkdtemp(join(tmpdir(), "topik-root-spelling-"));
    try {
      await mkdir(join(parent, "actual", "sub"), { recursive: true });
      await writeFile(join(parent, "actual", "data.txt"), "x", { mode: 0o644 });
      await symlink("actual", join(parent, "alias"), "dir");
      for (const suffix of ["", "/", "//", "/.", "/./", "/sub/.."]) {
        const read = (name: string) =>
          readPortableAssetFile({ root: `${parent}/${name}${suffix}`, path: "data.txt" });
        expect(await read("actual"), suffix).toMatchObject({ ok: true });
        expect(await read("alias"), suffix).toMatchObject({ ok: false });
        const classify = (name: string) =>
          classifyPortableNavigationPath({ root: `${parent}/${name}${suffix}`, path: "sub" });
        expect(await classify("actual"), suffix).toBe("directory");
        expect(await classify("alias"), suffix).toBe("other");
      }
      // The parent of the link's target is not the directory that holds the link.
      await symlink("actual/sub", join(parent, "deep"), "dir");
      await mkdir(join(parent, "sub"));
      await writeFile(join(parent, "data.txt"), "other", { mode: 0o644 });
      const root = `${parent}/deep/..`;
      expect(await readPortableAssetFile({ root, path: "data.txt" })).toMatchObject({ ok: false });
      expect(await classifyPortableNavigationPath({ root, path: "sub" })).toBe("other");
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  },
);

async function createMinimalWorktree(root: string): Promise<void> {
  await mkdir(join(root, ".git", "objects"), { recursive: true });
  await mkdir(join(root, ".git", "refs"), { recursive: true });
  await writeFile(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
}

async function createGitRepository(root: string): Promise<void> {
  await mkdir(root, { recursive: true });
  await git(root, "init", "-q");
  await git(root, "config", "user.email", "fixture@example.invalid");
  await git(root, "config", "user.name", "Fixture");
}

async function git(root: string, ...args: string[]): Promise<void> {
  await execFileAsync("/usr/bin/git", ["-C", root, ...args], { encoding: "utf8" });
}
