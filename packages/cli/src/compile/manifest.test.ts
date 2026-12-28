import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { ManifestSourceError } from "@topik/core";
import { compile } from "./index";
import { formatPublicCliError } from "../errors";
import { validate } from "../validate";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function snapshot(dir: string): Promise<Record<string, string>> {
  const paths = await readdir(dir, { recursive: true, withFileTypes: true });
  const result: Record<string, string> = {};
  for (const path of paths)
    if (path.isFile()) {
      const fullPath = join(path.parentPath, path.name);
      // Keys use "/" on every platform.
      result[fullPath.slice(dir.length + 1).replaceAll(sep, "/")] = (
        await readFile(fullPath)
      ).toString("base64");
    }
  return result;
}
const handler = (
  compile as unknown as {
    handler: (options: {
      dir: string;
      format: "json";
      dryRun: boolean;
      validate: boolean;
      links: "error";
    }) => Promise<void>;
  }
).handler;

test("manifest produces one generation and failures preserve prior output", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const dir = await mkdtemp(join(tmpdir(), "topik-manifest-cli-"));
  roots.push(dir);
  await mkdir(join(dir, "docs"));
  await writeFile(join(dir, "docs", "wiki.yaml"), "id: docs\ntitle: Docs\nnavigation: [index]");
  await writeFile(join(dir, "docs", "index.md"), "# Docs");
  await writeFile(
    join(dir, ".topik.yaml"),
    "version: 1\nnamespace: example/project\nsources: [{kind: wiki, config: docs/wiki.yaml}]",
  );
  const options = {
    dir,
    format: "json" as const,
    dryRun: false,
    validate: true,
    links: "error" as const,
  };
  await handler(options);
  const output = join(dir, ".topik");
  const before = await snapshot(output);
  expect(Object.keys(before)).toContain("resources/Wiki/docs.json");
  for (const manifest of [
    "version: 2\nsources: []",
    "version: 1\nnamespace: example/project\nsources: [{kind: wiki, config: docs/wiki.yaml}, {kind: collection, config: absent.yaml}]",
    "version: 1\nnamespace: example/project\nsources: [{kind: wiki, config: docs/wiki.yaml}, {kind: wiki, config: duplicate.yaml}]",
  ]) {
    await writeFile(join(dir, "duplicate.yaml"), "id: docs\ntitle: Duplicate");
    await writeFile(join(dir, ".topik.yaml"), manifest);
    await expect(handler(options)).rejects.toThrow();
    expect(await snapshot(output)).toEqual(before);
  }
  await writeFile(join(dir, ".topik.yaml"), "version: 1\nnamespace: example/project\nsources: []");
  await handler(options);
  expect(Object.keys(await snapshot(output)).sort()).toEqual([
    "materialization.json",
    "semantic.json",
  ]);
  expect(await readFile(join(dir, "docs", "index.md"), "utf8")).toBe("# Docs");
});

test("output with a resource over 1 MiB is validated and replaced by the next compile", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const dir = await mkdtemp(join(tmpdir(), "topik-manifest-cli-"));
  roots.push(dir);
  await writeFile(join(dir, "wiki.yaml"), "id: docs\ntitle: Docs\nnavigation: [index]");
  await writeFile(
    join(dir, ".topik.yaml"),
    "version: 1\nnamespace: example/project\nsources: [{kind: wiki, config: wiki.yaml}]",
  );
  const options = {
    dir,
    format: "json" as const,
    dryRun: false,
    validate: true,
    links: "error" as const,
  };
  const output = join(dir, ".topik");
  const validateOutput = (
    validate as unknown as {
      handler: (options: { path: string; graph: boolean; content: boolean }) => Promise<void>;
    }
  ).handler;
  // U+0001 is one byte in the source and six in JSON.
  const line = `${"\u0001".repeat(99)}\n`;
  for (const lines of [9_999, 9_998]) {
    await writeFile(join(dir, "index.md"), `\`\`\`\n${line.repeat(lines)}\`\`\`\n`);
    await handler(options);
    const { resources } = JSON.parse(await readFile(join(output, "materialization.json"), "utf8"));
    expect(Math.max(...resources.map(({ size }: { size: number }) => size))).toBeGreaterThan(
      lines * 594,
    );
    await validateOutput({ path: output, graph: true, content: true });
  }
});

test("manifest diagnostics show safe entry, kind, and root-relative config", () => {
  expect(
    formatPublicCliError(new ManifestSourceError("config-not-found", 2, "wiki", "docs/wiki.yaml")),
  ).toBe(
    ".topik.yaml sources[2] (wiki) docs/wiki.yaml: Required configuration file was not found.",
  );
  expect(
    formatPublicCliError(
      new ManifestSourceError("config-not-found", 1, "course", "lessons/course.yaml"),
    ),
  ).toBe(
    ".topik.yaml sources[1] (course) lessons/course.yaml: Required configuration file was not found.",
  );
  expect(
    formatPublicCliError(
      new ManifestSourceError("config-read-failed", 0, "collection", "/private/secret.yaml"),
    ),
  ).not.toContain("private");
});

test("manifest diagnostics show the safe offending field and conflicting file", () => {
  expect(
    formatPublicCliError(
      new ManifestSourceError("config-field-unknown", 0, "wiki", "docs/wiki.yaml", {
        field: "navigaton",
      }),
    ),
  ).toBe(
    ".topik.yaml sources[0] (wiki) docs/wiki.yaml field navigaton: Configuration contains an unknown field. Check the field name for typos or remove it.",
  );
  expect(
    formatPublicCliError(
      new ManifestSourceError("guide-duplicate", 1, "collection", "guides/foo.mdx", {
        relatedLocation: "guides/foo.md",
      }),
    ),
  ).toMatch(
    /^\.topik\.yaml sources\[1\] \(collection\) guides\/foo\.mdx \(conflicts with guides\/foo\.md\): /,
  );
  expect(
    formatPublicCliError(
      new ManifestSourceError("config-read-failed", 0, "wiki", "wiki.yaml", {
        reason: "executable",
      }),
    ),
  ).toBe(
    ".topik.yaml sources[0] (wiki) wiki.yaml: Configuration file could not be read safely. The file has executable permission bits; clear them, for example with chmod a-x.",
  );
  const tampered = new ManifestSourceError("config-invalid", 0, "wiki", "wiki.yaml");
  Object.defineProperty(tampered, "field", { value: "PRIVATE value: /tmp" });
  Object.defineProperty(tampered, "relatedLocation", { value: "/private/secret.md" });
  Object.defineProperty(tampered, "reason", { value: "PRIVATE /tmp" });
  expect(formatPublicCliError(tampered)).toBe(
    ".topik.yaml sources[0] (wiki) wiki.yaml: Configuration is invalid.",
  );
});

test("output of a wiki at the navigation limit is replaced, and one level more is explained", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const dir = await mkdtemp(join(tmpdir(), "topik-manifest-cli-"));
  roots.push(dir);
  await writeFile(join(dir, "index.md"), "# Docs");
  await writeFile(
    join(dir, ".topik.yaml"),
    "version: 1\nnamespace: example/project\nsources: [{kind: wiki, config: wiki.json}]",
  );
  const write = async (levels: number, title: string) => {
    let node: unknown = "index";
    for (let level = 0; level < levels; level++) node = { type: "group", title, children: [node] };
    const config = { id: "docs", title: "Docs", navigation: [node] };
    await writeFile(join(dir, "wiki.json"), JSON.stringify(config));
  };
  const options = {
    dir,
    format: "json" as const,
    dryRun: false,
    validate: true,
    links: "error" as const,
  };
  const output = join(dir, ".topik", "resources", "Wiki", "docs.json");
  for (const title of ["First", "Second"]) {
    await write(32, title);
    // The second run replaces the output of the first only if it recognizes it as its own.
    await handler(options);
    expect((await readFile(output, "utf8")).split(title)).toHaveLength(33);
  }
  await write(33, "Third");
  const error = await handler(options).catch((thrown: unknown) => thrown);
  expect(formatPublicCliError(error)).toBe(
    ".topik.yaml sources[0] (wiki) wiki.json: Configuration file could not be parsed. The configuration is nested too deeply; Wiki navigation can nest up to 32 levels.",
  );
});
