import { lstatSync, mkdtempSync, renameSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  OutputPublicationError,
  publishOutputDirectory,
  removeOutputDirectory,
  type OutputPublicationOptions,
} from "./publication";

const quotaErrno: number | undefined = constants.errno.EDQUOT;
const quotaErrors: [string, string][] =
  quotaErrno === undefined ? [] : [[`Unknown system error -${quotaErrno}`, "parent-not-writable"]];

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    lstatSync: vi.fn(actual.lstatSync),
    mkdtempSync: vi.fn(actual.mkdtempSync),
    renameSync: vi.fn(actual.renameSync),
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, mkdtemp: vi.fn(actual.mkdtemp) };
});

/** Owned when every file is named `owned-*`. */
const options: OutputPublicationOptions = {
  generationPrefix: ".test-generation-",
  priorPrefix: ".test-prior-",
  directories: ["data"],
  fileMode: 0o644,
  isOwned: (entries) =>
    entries.every((entry) => entry.kind === "directory" || entry.path.startsWith("data/owned-")),
};

describe.each(["linux", "darwin"] as const)("output publication (%s)", (platform) => {
  // Anchored publication needs a real Linux kernel; portable publication runs anywhere.
  const it = test.runIf(platform !== "linux" || process.platform === "linux");
  let root: string;
  let target: string;

  beforeEach(async () => {
    if (platform !== process.platform) {
      vi.spyOn(process, "platform", "get").mockReturnValue(platform);
    }
    root = await mkdtemp(join(tmpdir(), "topik-output-publication-"));
    target = join(root, "out");
    await publishOutputDirectory(target, [{ path: "data/owned-1", bytes: "first" }], options);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(renameSync).mockReset().mockImplementation(actual.renameSync);
    vi.mocked(lstatSync).mockReset().mockImplementation(actual.lstatSync);
    vi.mocked(mkdtempSync).mockReset().mockImplementation(actual.mkdtempSync);
    const promises = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(mkdtemp).mockReset().mockImplementation(promises.mkdtemp);
    await rm(root, { recursive: true, force: true });
  });

  it("replaces an owned output and refuses a foreign one", async () => {
    await publishOutputDirectory(target, [{ path: "data/owned-2", bytes: "second" }], options);
    expect(await readdir(join(target, "data"))).toEqual(["owned-2"]);

    await writeFile(join(target, "data", "author.txt"), "keep");
    await expect(publishOutputDirectory(target, [], options)).rejects.toMatchObject({
      reason: "not-owned",
    });
    await expect(removeOutputDirectory(target, options)).rejects.toBeInstanceOf(
      OutputPublicationError,
    );
    expect(await readFile(join(target, "data", "author.txt"), "utf8")).toBe("keep");
  });

  it("retains the previous output after a failed publication unless asked to remove it", async () => {
    const failure = Object.assign(new Error("Injected"), { code: "EIO" });
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(renameSync).mockImplementation((from, to) => {
      if (String(from).includes(".test-generation-")) throw failure;
      actual.renameSync(from, to);
    });

    const error = await publishOutputDirectory(target, [], options).catch((e: unknown) => e);
    expect(error).toMatchObject({ reason: "publication-failed", cause: failure });
    const priors = (await readdir(root)).filter((name) => name.startsWith(".test-prior-"));
    expect(priors).toHaveLength(1);
    expect(await readdir(join(root, priors[0], "data"))).toEqual(["owned-1"]);

    actual.renameSync(join(root, priors[0]), target);
    await expect(
      publishOutputDirectory(target, [], { ...options, removePriorOnFailure: true }),
    ).rejects.toBe(failure);
    expect(await readdir(root)).toEqual([]);
  });

  it.each<[string, string | undefined]>([
    // Node.js has no name for EDQUOT, and Windows has no such error.
    ...quotaErrors,
    ["EACCES", "parent-not-writable"],
    ["EPERM", "parent-not-writable"],
    ["EROFS", "parent-not-writable"],
    ["ENOSPC", "parent-not-writable"],
    ["ENOENT", undefined],
    ["ENOTDIR", undefined],
  ])("keeps the output when staging beside it fails with %s", async (code, reason) => {
    const errno = Number(/-\d+$/u.exec(code)?.[0] ?? -1000);
    const failure = Object.assign(new Error(`${code}: ${root}`), { code, errno });
    vi.mocked(mkdtemp).mockRejectedValue(failure);
    vi.mocked(mkdtempSync).mockImplementation(() => {
      throw failure;
    });

    const error = await publishOutputDirectory(target, [], options).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OutputPublicationError);
    expect(error).toMatchObject({ reason, cause: failure });
    expect((error as Error).message).not.toContain(root);
    expect(await readdir(root)).toEqual(["out"]);
    expect(await readdir(join(target, "data"))).toEqual(["owned-1"]);
  });

  it("refuses to move aside a directory swapped in after ownership was proven", async () => {
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    const moved = join(root, "moved");
    let swapped = false;
    vi.mocked(lstatSync).mockImplementation(((path: string, ...rest: never[]) => {
      // Swap the target just before the backup name is checked, after staging completed.
      if (!swapped && String(path).includes(".test-prior-")) {
        swapped = true;
        actual.renameSync(target, moved);
        actual.mkdirSync(target);
        actual.writeFileSync(join(target, "foreign.txt"), "keep");
      }
      return actual.lstatSync(path, ...rest);
    }) as typeof lstatSync);

    await expect(
      publishOutputDirectory(target, [{ path: "data/owned-2", bytes: "second" }], options),
    ).rejects.toThrow(/changed after its ownership was proven/u);
    expect(swapped).toBe(true);
    expect(await readdir(target)).toEqual(["foreign.txt"]);
    expect(await readdir(join(moved, "data"))).toEqual(["owned-1"]);
    expect((await readdir(root)).sort()).toEqual(["moved", "out"]);
  });

  it("never follows a directory replaced by a link while removing the previous output", async () => {
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "owned-1"), "outside file");
    let prior = "";
    vi.mocked(renameSync).mockImplementation((from, to) => {
      if (String(from) === target || String(from).endsWith(`/${"out"}`)) prior = String(to);
      actual.renameSync(from, to);
      if (String(from).includes(".test-generation-")) {
        // After publication, before the previous output is removed.
        actual.renameSync(join(prior, "data"), join(root, "displaced"));
        actual.symlinkSync(outside, join(prior, "data"), "dir");
      }
    });

    // The new output is live; the tampered previous output is kept, not followed.
    await expect(
      publishOutputDirectory(target, [{ path: "data/owned-2", bytes: "second" }], options),
    ).resolves.toEqual({ priorRetained: true });
    expect(prior).not.toBe("");
    expect(await readFile(join(outside, "owned-1"), "utf8")).toBe("outside file");
    expect(await readdir(join(target, "data"))).toEqual(["owned-2"]);
  });

  it("reports a previous output it cannot remove once the new output is live", async () => {
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(renameSync).mockImplementation((from, to) => {
      actual.renameSync(from, to);
      if (String(from).includes(".test-generation-")) {
        // Make the moved-aside output fail ownership re-verification during removal.
        const prior = (actual.readdirSync(root) as string[]).find((name) =>
          name.startsWith(".test-prior-"),
        )!;
        actual.writeFileSync(join(root, prior, "data", "foreign.txt"), "keep");
      }
    });

    await expect(
      publishOutputDirectory(target, [{ path: "data/owned-2", bytes: "second" }], options),
    ).resolves.toEqual({ priorRetained: true });
    expect(await readdir(join(target, "data"))).toEqual(["owned-2"]);
    const priors = (await readdir(root)).filter((name) => name.startsWith(".test-prior-"));
    expect(priors).toHaveLength(1);
    vi.mocked(renameSync).mockImplementation(actual.renameSync);
    await expect(
      publishOutputDirectory(target, [{ path: "data/owned-3", bytes: "third" }], options),
    ).resolves.toEqual({ priorRetained: false });
  });

  it("removes an owned or empty output and ignores a missing one", async () => {
    await removeOutputDirectory(target, options);
    expect(await readdir(root)).toEqual([]);
    await removeOutputDirectory(target, options);
    await removeOutputDirectory(join(root, "missing", "out"), options);
    await expect(readdir(join(root, "missing"))).rejects.toMatchObject({ code: "ENOENT" });

    await mkdir(target);
    await removeOutputDirectory(target, options);
    expect(await readdir(root)).toEqual([]);
  });
});

// Modes do not restrict root, and only Linux publishes through anchored descriptors.
describe.runIf(process.platform === "linux" && process.getuid?.() !== 0)(
  "output publication below restricted directories",
  () => {
    const files = [{ path: "data/owned-1", bytes: "first" }];
    let root: string;
    let ancestor: string;
    let parent: string;
    let target: string;

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), "topik-output-publication-"));
      ancestor = join(root, "ancestor");
      parent = join(ancestor, "parent");
      target = join(parent, "out");
      await mkdir(parent, { recursive: true });
    });

    afterEach(async () => {
      await chmod(ancestor, 0o755);
      await chmod(parent, 0o755);
      await chmod(target, 0o755).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    });

    test("publishes, replaces and removes when no parent directory is readable", async () => {
      await chmod(parent, 0o311);
      await chmod(ancestor, 0o111);
      await publishOutputDirectory(target, files, options);
      await expect(
        publishOutputDirectory(target, [{ path: "data/owned-2", bytes: "second" }], options),
      ).resolves.toEqual({ priorRetained: false });
      expect(await readdir(join(target, "data"))).toEqual(["owned-2"]);

      // Missing directories are created below them with the published mode.
      await publishOutputDirectory(join(parent, "new", "deep", "out"), files, options);
      for (const created of [join(parent, "new"), join(parent, "new", "deep")]) {
        expect((await stat(created)).mode & 0o777).toBe(0o755);
      }

      await removeOutputDirectory(target, options);
      expect((await stat(parent)).mode & 0o777).toBe(0o311);
      await chmod(parent, 0o755);
      expect(await readdir(parent)).toEqual(["new"]);
    });

    test("refuses a link or file on the path below an unreadable directory", async () => {
      const outside = join(root, "outside");
      await mkdir(outside);
      await symlink(outside, join(parent, "link"), "dir");
      await writeFile(join(parent, "file"), "keep");
      await chmod(parent, 0o311);
      await chmod(ancestor, 0o111);
      for (const name of ["link", "file"]) {
        for (const path of [join(parent, name, "out"), join(parent, name, "deep", "out")]) {
          await expect(publishOutputDirectory(path, files, options)).rejects.toMatchObject({
            reason: "ancestor-collision",
          });
          await expect(removeOutputDirectory(path, options)).rejects.toMatchObject({
            reason: "ancestor-collision",
          });
        }
      }
      await expect(
        publishOutputDirectory(join(parent, "link"), files, options),
      ).rejects.toMatchObject({ reason: "target-collision" });
      expect(await readdir(outside)).toEqual([]);
    });

    test.each(["linux", "darwin"] as const)(
      "names a parent directory it cannot write to (%s)",
      async (platform) => {
        vi.spyOn(process, "platform", "get").mockReturnValue(platform);
        await chmod(parent, 0o555);
        try {
          await expect(publishOutputDirectory(target, files, options)).rejects.toMatchObject({
            name: "OutputPublicationError",
            reason: "parent-not-writable",
          });
        } finally {
          vi.restoreAllMocks();
        }
        expect(await readdir(parent)).toEqual([]);
      },
    );

    test("does not report a permission failure as a link collision", async () => {
      await mkdir(target);
      await chmod(target, 0o311);
      const failure = await publishOutputDirectory(target, files, options).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(OutputPublicationError);
      expect(failure).toMatchObject({
        message: "output directory could not be opened safely",
        reason: undefined,
      });

      await chmod(ancestor, 0o600);
      await expect(publishOutputDirectory(target, files, options)).rejects.toMatchObject({
        reason: "ancestor-unsafe",
      });
      await expect(removeOutputDirectory(target, options)).rejects.toMatchObject({
        reason: "ancestor-unsafe",
      });
    });
  },
);
