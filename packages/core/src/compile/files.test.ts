import { constants } from "node:fs";
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  assertRegularFileWithinRoot,
  DOCUMENT_MAX_BYTES,
  mapWithConcurrency,
  readRegularFileWithinRoot,
} from "./files";
import { compileWiki } from "./wiki";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    open: vi.fn(actual.open),
    realpath: vi.fn(actual.realpath),
  };
});
let root: string;
let outside: string;
const linuxTest = test.skipIf(process.platform !== "linux");
const platforms = ["native", "darwin", "win32"] as const;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "topik-contained-")));
  outside = await realpath(await mkdtemp(join(tmpdir(), "topik-outside-")));
  await mkdir(join(root, "pages"));
  await writeFile(join(root, "pages/intro.md"), "# Contained\n");
  await writeFile(join(outside, "intro.md"), "# Outside\n");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(lstat).mockReset();
  vi.mocked(open).mockReset();
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(lstat).mockImplementation(actual.lstat);
  vi.mocked(open).mockImplementation(actual.open);
  vi.mocked(realpath).mockReset();
  vi.mocked(realpath).mockImplementation(actual.realpath);
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

async function swapPages() {
  await rename(join(root, "pages"), join(root, "original-pages"));
  await symlink(outside, join(root, "pages"), "dir");
}

test("reads and asserts contained regular files at the root and in nested directories", async () => {
  await writeFile(join(root, "config.yaml"), "id: docs\n");
  expect(await readRegularFileWithinRoot(join(root, "config.yaml"), root, "utf8")).toBe(
    "id: docs\n",
  );
  expect(await readRegularFileWithinRoot(join(root, "pages/intro.md"), root)).toEqual(
    Buffer.from("# Contained\n"),
  );
  await expect(
    assertRegularFileWithinRoot(join(root, "pages/intro.md"), root),
  ).resolves.toBeUndefined();
  await expect(readRegularFileWithinRoot(join(root, "pages"), root)).rejects.toMatchObject({
    id: "file-not-regular",
  });
  await expect(readRegularFileWithinRoot(join(outside, "intro.md"), root)).rejects.toMatchObject({
    id: "file-outside-compilation-root",
  });
});

linuxTest(
  "compilation rejects an intermediate directory swapped after the successful file lstat",
  async () => {
    await writeFile(
      join(root, "wiki.yaml"),
      "id: docs\ntitle: Docs\nnavigation:\n  - pages/intro\n",
    );
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    let swapped = false;
    vi.mocked(lstat).mockImplementation(async (...args) => {
      const result = await actual.lstat(...args);
      if (args[0] === join(root, "pages/intro.md") && !swapped) {
        swapped = true;
        await swapPages();
      }
      return result;
    });
    await expect(compileWiki({ dir: root })).rejects.toMatchObject({ id: "file-not-regular" });
    expect(swapped).toBe(true);
    expect(await readFile(join(outside, "intro.md"), "utf8")).toBe("# Outside\n");
  },
);

linuxTest(
  "a directory swapped after opening stays anchored to the original directory",
  async () => {
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    let swapped = false;
    vi.mocked(open).mockImplementation(async (...args) => {
      const handle = await actual.open(...args);
      if (String(args[0]).endsWith("/pages") && !swapped) {
        swapped = true;
        await swapPages();
      }
      return handle;
    });
    expect(await readRegularFileWithinRoot(join(root, "pages/intro.md"), root, "utf8")).toBe(
      "# Contained\n",
    );
    expect(swapped).toBe(true);
  },
);

linuxTest("rejects a source root ancestor swapped after lstat", async () => {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  await mkdir(join(outside, "pages"));
  await writeFile(join(outside, "pages/intro.md"), "# Outside\n");
  const originalRoot = `${root}-original`;
  vi.mocked(lstat).mockImplementation(async (...args) => {
    const result = await actual.lstat(...args);
    await rename(root, originalRoot);
    await symlink(outside, root, "dir");
    return result;
  });
  try {
    await expect(
      readRegularFileWithinRoot(join(root, "pages/intro.md"), root),
    ).rejects.toMatchObject({ id: "file-not-regular" });
  } finally {
    await rm(originalRoot, { recursive: true, force: true });
  }
});

linuxTest.each([false, true])("closes all handles after a read (swap: %s)", async (swap) => {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const handles: Awaited<ReturnType<typeof open>>[] = [];
  vi.mocked(open).mockImplementation(async (...args) => {
    if (swap && String(args[0]).endsWith("/pages")) await swapPages();
    const handle = await actual.open(...args);
    handles.push(handle);
    return handle;
  });
  const reading = readRegularFileWithinRoot(join(root, "pages/intro.md"), root);
  if (swap) await expect(reading).rejects.toMatchObject({ id: "file-not-regular" });
  else await expect(reading).resolves.toEqual(Buffer.from("# Contained\n"));
  expect(handles.length).toBeGreaterThan(0);
  for (const handle of handles)
    await expect(handle.stat()).rejects.toMatchObject({ code: "EBADF" });
});

test("a final-component symlink swapped at open is rejected", async () => {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(open).mockImplementation(async (...args) => {
    if (basename(String(args[0])) === "intro.md") {
      await rm(join(root, "pages/intro.md"));
      await symlink(join(outside, "intro.md"), join(root, "pages/intro.md"));
    }
    return actual.open(...args);
  });
  await expect(readRegularFileWithinRoot(join(root, "pages/intro.md"), root)).rejects.toMatchObject(
    { id: "file-not-regular" },
  );
});

test.each(platforms)("selects the contained reader for %s", async (platform) => {
  if (platform !== "native") vi.spyOn(process, "platform", "get").mockReturnValue(platform);
  expect(await readRegularFileWithinRoot(join(root, "pages/intro.md"), root, "utf8")).toBe(
    "# Contained\n",
  );
  const openedPaths = vi.mocked(open).mock.calls.map(([path]) => String(path));
  if (process.platform === "linux") {
    expect(openedPaths.some((path) => path.startsWith("/proc/self/fd/"))).toBe(true);
  } else {
    expect(openedPaths).toEqual([join(root, "pages/intro.md")]);
  }
});

test.each(platforms)("rejects traversal and static symlink escapes on %s", async (platform) => {
  if (platform !== "native") vi.spyOn(process, "platform", "get").mockReturnValue(platform);
  await symlink(outside, join(root, "escape"), "junction");
  await symlink(outside, join(root, "directory-link"), "dir");
  await symlink(join(root, "pages"), join(outside, "back"), "junction");
  await symlink(join(outside, "intro.md"), join(root, "outside.md"));
  await symlink(join(root, "pages/intro.md"), join(root, "alias.md"));

  for (const path of [
    join(root, relative(root, join(outside, "intro.md"))),
    join(outside, "back/intro.md"),
    join(root, "escape/intro.md"),
    join(root, "directory-link/intro.md"),
    join(root, "outside.md"),
  ]) {
    await expect(readRegularFileWithinRoot(path, root)).rejects.toMatchObject({
      id: "file-outside-compilation-root",
    });
  }
  await expect(readRegularFileWithinRoot(join(root, "alias.md"), root)).rejects.toMatchObject({
    id: "file-not-regular",
  });
  await expect(readRegularFileWithinRoot(join(root, "pages"), root)).rejects.toMatchObject({
    id: "file-not-regular",
  });
  expect(open).not.toHaveBeenCalled();
});

test.each(["darwin", "win32"] as const)(
  "allows ancestor aliases but rejects a symlinked source root on %s",
  async (platform) => {
    vi.spyOn(process, "platform", "get").mockReturnValue(platform);
    const alias = join(outside, "alias");
    await symlink(root, alias, "junction");
    expect(
      await readRegularFileWithinRoot(join(alias, "pages/intro.md"), join(alias, "pages"), "utf8"),
    ).toBe("# Contained\n");
    await expect(
      readRegularFileWithinRoot(join(alias, "pages/intro.md"), alias),
    ).rejects.toMatchObject({
      id: "file-not-regular",
    });
  },
);

test.each(["darwin", "win32"] as const)(
  "rejects replacement before open and closes the portable handle on %s",
  async (platform) => {
    vi.spyOn(process, "platform", "get").mockReturnValue(platform);
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    let opened: Awaited<ReturnType<typeof open>> | undefined;
    vi.mocked(open).mockImplementation(async (...args) => {
      await rename(join(root, "pages/intro.md"), join(root, "pages/original.md"));
      await symlink(join(outside, "intro.md"), join(root, "pages/intro.md"));
      // Model an open without O_NOFOLLOW: the handle identity must still be checked.
      opened = await actual.open(args[0], constants.O_RDONLY);
      return opened;
    });
    await expect(
      readRegularFileWithinRoot(join(root, "pages/intro.md"), root),
    ).rejects.toMatchObject({
      id: "file-not-regular",
      location: "pages/intro.md",
    });
    expect(opened).toBeDefined();
    await expect(opened!.stat()).rejects.toMatchObject({ code: "EBADF" });
  },
);

test.each(["darwin", "win32"] as const)(
  "reads the checked portable handle after path replacement on %s",
  async (platform) => {
    vi.spyOn(process, "platform", "get").mockReturnValue(platform);
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    let opened: Awaited<ReturnType<typeof open>> | undefined;
    vi.mocked(open).mockImplementation(async (...args) => {
      opened = await actual.open(...args);
      await rename(join(root, "pages/intro.md"), join(root, "pages/original.md"));
      await writeFile(join(root, "pages/intro.md"), "# Replacement\n");
      return opened;
    });
    expect(await readRegularFileWithinRoot(join(root, "pages/intro.md"), root, "utf8")).toBe(
      "# Contained\n",
    );
    expect(opened).toBeDefined();
    await expect(opened!.stat()).rejects.toMatchObject({ code: "EBADF" });
  },
);

linuxTest("fails closed when procfs descriptor traversal is unavailable", async () => {
  const close = vi.fn(async () => {});
  vi.mocked(open).mockImplementationOnce(
    async () =>
      ({
        fd: 2147483647,
        stat: async () => ({ isDirectory: () => true }),
        close: async () => {
          await close();
        },
      }) as Awaited<ReturnType<typeof open>>,
  );
  await expect(readRegularFileWithinRoot(join(root, "pages/intro.md"), root)).rejects.toMatchObject(
    { id: "file-safe-read-unsupported" },
  );
  expect(constants.O_NOFOLLOW).toBeTypeOf("number");
  expect(open).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledOnce();
});

linuxTest(
  "compiles beneath an ancestor with search permission but no read permission",
  async () => {
    const sourceRoot = join(root, "pages");
    await writeFile(join(sourceRoot, "wiki.yaml"), "id: docs\ntitle: Docs\nnavigation: [intro]\n");
    await chmod(root, 0o111);
    try {
      const result = await compileWiki({ dir: sourceRoot });
      expect(result.resources).toContainEqual(
        expect.objectContaining({
          type: "WikiPage",
          spec: expect.objectContaining({ title: "Contained" }),
        }),
      );
    } finally {
      await chmod(root, 0o700);
    }
  },
);

test("bounded mapping keeps order, limits concurrency and reports the earliest failure", async () => {
  let active = 0;
  let peak = 0;
  const delays = Array.from({ length: 50 }, (_, index) => (index * 7) % 5);
  const results = await mapWithConcurrency(delays, 4, async (delay, index) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, delay));
    active--;
    return index;
  });
  expect(results).toEqual(delays.map((_, index) => index));
  expect(peak).toBe(4);
  expect(await mapWithConcurrency([], 4, async () => 1)).toEqual([]);

  const started: number[] = [];
  await expect(
    mapWithConcurrency([0, 30, 0, 0, 0, 0, 0], 3, async (delay, index) => {
      started.push(index);
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (index >= 1) throw new Error(`failed ${index}`);
      return index;
    }),
  ).rejects.toThrow("failed 1");
  expect(started).not.toContain(6);
});

const COMPOSED = "café.md";
const DECOMPOSED = "café.md";

/**
 * Simulate a normalization-insensitive volume that stores names decomposed (HFS+, or APFS for
 * names created decomposed): lookups ignore the form and realpath reports the stored NFD form.
 */
async function simulateDecomposedVolume(): Promise<void> {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const stored = (path: unknown) => (typeof path === "string" ? path.normalize("NFC") : path);
  vi.mocked(realpath).mockImplementation((async (path: Parameters<typeof actual.realpath>[0]) =>
    String(await actual.realpath(stored(path) as string)).normalize(
      "NFD",
    )) as typeof actual.realpath);
  vi.mocked(lstat).mockImplementation(((path: string, options?: object) =>
    actual.lstat(stored(path) as string, options as never)) as typeof actual.lstat);
  vi.mocked(open).mockImplementation(((path: string, ...rest: unknown[]) =>
    (actual.open as (...values: unknown[]) => unknown)(
      stored(path),
      ...rest,
    )) as typeof actual.open);
}

test.each(platforms)(
  "reads an NFC-authored name that the volume resolves decomposed on %s",
  async (platform) => {
    if (platform !== "native") vi.spyOn(process, "platform", "get").mockReturnValue(platform);
    await writeFile(join(root, "pages", COMPOSED), "# Café\n");
    await simulateDecomposedVolume();

    expect(await readRegularFileWithinRoot(join(root, "pages", COMPOSED), root, "utf8")).toBe(
      "# Café\n",
    );
  },
);

test.for(platforms)(
  "keeps NFC and NFD siblings distinct and refuses a link between them on %s",
  async (platform, context) => {
    if (platform !== "native") vi.spyOn(process, "platform", "get").mockReturnValue(platform);
    await writeFile(join(root, "pages", DECOMPOSED), "# Decomposed\n");
    try {
      await writeFile(join(root, "pages", COMPOSED), "# Composed\n", { flag: "wx" });
    } catch {
      // A normalization-insensitive filesystem cannot hold both spellings.
      return context.skip();
    }
    const composedPath = join(root, "pages", COMPOSED);
    expect(await readRegularFileWithinRoot(composedPath, root, "utf8")).toBe("# Composed\n");

    await rm(composedPath);
    try {
      await symlink(DECOMPOSED, composedPath);
    } catch (error) {
      if (process.platform === "win32") return context.skip();
      throw error;
    }
    await expect(readRegularFileWithinRoot(composedPath, root)).rejects.toMatchObject({
      id: "file-not-regular",
    });
  },
);

/** Count the bytes read through opened files, and run `beforeRead` before the first read. */
async function countReads(beforeRead = async () => {}) {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const count = { bytes: 0 };
  let started = false;
  vi.mocked(open).mockImplementation(async (...args) => {
    const handle = await actual.open(...args);
    const read = handle.read.bind(handle) as (...values: unknown[]) => Promise<{
      bytesRead: number;
    }>;
    handle.read = (async (...values: unknown[]) => {
      if (!started) {
        started = true;
        await beforeRead();
      }
      const result = await read(...values);
      count.bytes += result.bytesRead;
      return result;
    }) as unknown as typeof handle.read;
    handle.readFile = (() => {
      throw new Error("Not bounded");
    }) as typeof handle.readFile;
    return handle;
  });
  return count;
}

test("refuses a document over the size limit without reading it", async () => {
  const path = join(root, "pages/large.md");
  await writeFile(path, "# Large\n");
  await truncate(path, DOCUMENT_MAX_BYTES);
  expect(await readRegularFileWithinRoot(path, root)).toHaveLength(DOCUMENT_MAX_BYTES);
  // Sparse, so it takes no disk space.
  await truncate(path, 3 * 1024 ** 3);
  const count = await countReads();
  await expect(readRegularFileWithinRoot(path, root)).rejects.toMatchObject({
    id: "document-too-large",
    location: "pages/large.md",
  });
  expect(count.bytes).toBe(0);
  await writeFile(join(root, "wiki.yaml"), "id: tw\ntitle: Wiki\nnavigation:\n  - pages/large\n");
  await expect(compileWiki({ dir: root })).rejects.toMatchObject({
    id: "document-too-large",
    location: "pages/large.md",
  });
});

test.each([
  ["reads all of a document that grows", 100_000, true],
  ["stops reading a document that grows past the limit", DOCUMENT_MAX_BYTES, false],
])("%s after its size was read", async (_case, added, accepted) => {
  const path = join(root, "pages/intro.md");
  const count = await countReads(() => appendFile(path, "x".repeat(added)));
  const reading = readRegularFileWithinRoot(path, root, "utf8");
  if (accepted) expect(await reading).toBe(`# Contained\n${"x".repeat(added)}`);
  else await expect(reading).rejects.toMatchObject({ id: "document-too-large" });
  expect(count.bytes).toBeLessThanOrEqual(DOCUMENT_MAX_BYTES + 1);
});
