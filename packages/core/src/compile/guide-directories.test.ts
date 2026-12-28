import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { collectionGuideFilter } from "../config/collection";
import { compileGuides } from "./guide";
import { compile, lint } from "./index";
import { listManifestDocuments } from "./manifest";

// Modes do not stop root or Windows from reading a directory, so the failure is simulated.
const control = vi.hoisted(() => ({ name: "", code: "" }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  const readdir = (path: string, options: never) =>
    control.name !== "" && basename(path) === control.name
      ? Promise.reject(
          Object.assign(new Error(`${control.code}: scandir '${path}'`), { code: control.code }),
        )
      : original.readdir(path, options);
  return { ...original, readdir };
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "guide-directories-"));
  await mkdir(join(dir, "blog", "team", "private"), { recursive: true });
  await writeFile(
    join(dir, ".topik.yaml"),
    "version: 1\nnamespace: test\nsources: [{kind: collection, config: blog/collection.yaml}]\n",
  );
  await writeFile(join(dir, "blog", "top.md"), "# Top\n");
  await writeFile(join(dir, "blog", "team", "private", "hidden.md"), "# Hidden\n");
  await configure("");
});
afterEach(async () => {
  control.name = "";
  await rm(dir, { recursive: true, force: true });
});
const configure = (exclude: string) =>
  writeFile(
    join(dir, "blog", "collection.yaml"),
    `id: blog\ntitle: Blog\ninclude: ["**/*.md"]\nexclude: [${exclude}]\n`,
  );

test.each([
  ["EACCES", undefined],
  ["ENOENT", "changed-during-read"],
])("names a subdirectory whose listing fails with %s", async (code, reason) => {
  Object.assign(control, { name: "private", code });
  const error = await compileGuides({ dir: join(dir, "blog") }).catch((error: unknown) => error);
  expect(error).toMatchObject({ id: "directory-read-failed", location: "team/private" });
  expect((error as { reason?: string }).reason).toBe(reason);
  expect(String(error)).not.toContain(dir);

  const located = { id: "directory-read-failed", location: "blog/team/private" };
  await expect(compile({ dir })).rejects.toMatchObject(located);
  await expect(listManifestDocuments({ dir })).rejects.toMatchObject(located);
  const { failures } = await lint({ dir });
  expect(failures).toMatchObject([{ error: located }]);
});

test("fails when the collection directory itself cannot be listed", async () => {
  Object.assign(control, { name: "blog", code: "ENOENT" });
  await expect(compile({ dir })).rejects.toMatchObject({
    id: "directory-read-failed",
    location: "blog/collection.yaml",
  });
});

test.each([
  "team/**",
  "team/**/**",
  "team/private/**/**/*",
  "team/**/?*",
  "team/**/*/*",
  "team/*/**",
  "**/private/**/*",
  "**",
])("does not read a directory that exclude %s covers", async (pattern) => {
  Object.assign(control, { name: "private", code: "EACCES" });
  await configure(JSON.stringify(pattern));
  const { resources } = await compileGuides({ dir: join(dir, "blog") });
  expect(resources.map(({ name }) => name)).toEqual(pattern === "**" ? [] : ["blog-top"]);
});

test("covers a directory only when exclude matches every file below it", () => {
  const names = ["a", "b", "a.md", "b.md"];
  const paths = (depth: number): string[] =>
    depth === 1
      ? names
      : names.flatMap((name) => paths(depth - 1).map((rest) => `${name}/${rest}`));
  const files = [2, 3, 4].flatMap(paths).filter((path) => path.endsWith(".md"));
  let covered = 0;
  for (const pattern of [
    "**",
    "**/*",
    "**/**",
    "a/**",
    "a/**/*",
    "a/**/**",
    "**/a/**",
    "a/**/b/**",
    "?/**",
    "a*/**",
    "a",
    "a/*",
    "a/*.md",
    "a/**/*.md",
    "a/**/a.md",
    "**/*.md",
    "a/*/**",
    "**/a",
    "*",
    "*/*",
    "a/**/?*",
    "a/**/??*",
    "a/**/*/*",
    "a/*/**/*",
    "a/**/*/**",
    "**/*/*",
    "**/a/**/*/*",
    "a/*/*",
  ]) {
    const all = collectionGuideFilter({ include: ["**"] });
    const filter = collectionGuideFilter({ include: ["**"], exclude: [pattern] });
    for (const directory of [1, 2, 3].flatMap(paths)) {
      if (!filter.excludesDirectory(directory)) continue;
      covered++;
      for (const file of files)
        if (file.startsWith(`${directory}/`) && all.matches(file))
          expect(filter.matches(file), `${pattern} ${file}`).toBe(false);
    }
  }
  expect(covered).toBeGreaterThan(0);
  const partial = collectionGuideFilter({ include: ["**"], exclude: ["a/*", "a/**/*.md"] });
  expect(partial.excludesDirectory("a")).toBe(false);
  const deeper = collectionGuideFilter({ include: ["**"], exclude: ["a/**/*/*"] });
  expect(["a", "a/b", "a/b/c", "b/a"].map((path) => deeper.excludesDirectory(path))).toEqual([
    false,
    true,
    true,
    false,
  ]);
});
