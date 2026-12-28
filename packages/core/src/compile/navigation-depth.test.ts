import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import type { Wiki } from "@topik/schema/wiki/v1";
import { stringify } from "yaml";
import { initializeSourceProject } from "../source/initialize";
import { planSourceUpdates } from "../source/plan";
import { digestSourceTree, readSourceProject } from "../source/project";
import { decodeSource, encodeSource } from "../source/syntax";
import { classifyCompileFailure } from "./failure";
import { compileManifest } from "./manifest";
import { lint } from "./index";
import { compileWiki } from "./wiki";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "topik-navigation-depth-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const LIMIT = 32;
const page = { type: "page", slug: "home", icon: "star" };

/** A tab with a dropdown with nested groups, so `levels` counts every container. */
function config(levels: number, leaf: unknown = page) {
  let node = leaf;
  for (let level = levels; level > 0; level--)
    node = {
      type: level === 1 ? "tab" : level === 2 ? "dropdown" : "group",
      title: `Level ${level}`,
      children: [node],
    };
  return { id: "docs", title: "Docs", navigation: [node] };
}

const formats = [
  ["block YAML", "wiki.yaml", (value: unknown) => stringify(value)],
  [
    "flow YAML",
    "wiki.yaml",
    (value: Record<string, unknown>) =>
      Object.entries(value)
        .map(([key, entry]) => `${key}: ${JSON.stringify(entry)}\n`)
        .join(""),
  ],
  ["JSON", "wiki.json", (value: unknown) => JSON.stringify(value)],
  ["indented JSON", "wiki.json", (value: unknown) => JSON.stringify(value, null, 2)],
] as const;

const manifest = (path: string) =>
  `version: 1\nnamespace: example/depth\nsources: [{kind: wiki, config: docs/${path}}]\n`;
const home = "---\nid: home\n---\n# Home\n";

async function project(path: string, text: string) {
  await mkdir(join(dir, "docs"), { recursive: true });
  await writeFile(join(dir, ".topik.yaml"), manifest(path));
  await writeFile(join(dir, "docs", path), text);
  await writeFile(join(dir, "docs", "home.md"), home);
}

function deepest(wiki: Wiki) {
  let nodes = wiki.spec.navigation as unknown as Record<string, unknown>[];
  let levels = 0;
  for (; Array.isArray(nodes[0].children); levels++)
    nodes = nodes[0].children as Record<string, unknown>[];
  return { levels, node: nodes[0] };
}

describe.each(formats)("navigation nested in %s", (_format, path, write) => {
  test("compiles and lints at the limit", async () => {
    await project(path, write(config(LIMIT)));
    const { resources } = await compileManifest({ dir });
    const wiki = resources.find((resource): resource is Wiki => resource.type === "Wiki")!;
    expect(deepest(wiki)).toEqual({
      levels: LIMIT,
      node: expect.objectContaining({ type: "page", icon: "star" }),
    });
    expect((await compileWiki({ dir: join(dir, "docs") })).resources).toHaveLength(2);
    expect((await lint({ dir })).diagnostics).toEqual([]);
  });

  test("is read, edited and written at the limit", async () => {
    const tree = Object.entries({
      ".topik.yaml": manifest(path),
      [`docs/${path}`]: write(config(LIMIT)),
      "docs/home.md": home,
    }).map(([name, text]) => ({ path: name, mode: "100644" as const, bytes: encodeSource(text) }));
    const source = await readSourceProject({ tree });
    const desired = structuredClone(source.compilation.resources);
    const wiki = desired.find((resource): resource is Wiki => resource.type === "Wiki")!;
    deepest(wiki).node.icon = "moon";
    const planned = await planSourceUpdates({
      project: source,
      expectedTreeDigest: source.treeDigest,
      packageCohort: "a".repeat(64),
      desiredResources: desired,
      operations: [{ kind: "update", resource: "Wiki/docs" }],
      authority: {
        resources: ["Wiki/docs"],
        exclusive: [],
        shared: source.configurations,
        create: [],
      },
    });
    if (!planned.ok) throw new Error(JSON.stringify(planned.diagnostics));
    expect(planned.plan.changes.map((change) => change.path)).toEqual([`docs/${path}`]);
    expect(decodeSource(planned.plan.changes[0].candidate!.bytes)).toContain("moon");

    const initialized = await initializeSourceProject({
      tree: [],
      expectedTreeDigest: digestSourceTree([]),
      packageCohort: "a".repeat(64),
      intent: {
        namespace: "example/depth",
        source: { kind: "wiki", config: `docs/${path}`, id: "docs", title: "Docs" },
      },
      resources: desired,
      createPaths: [".topik.yaml", `docs/${path}`, "docs/home.md"],
    });
    expect(initialized.ok, JSON.stringify(initialized)).toBe(true);
  });

  // The innermost list of the empty chain is at the parse limit, so the schema refuses it.
  test.each([
    ["one level over", config(LIMIT + 1)],
    ["one empty level over", config(LIMIT, { type: "group", title: "Last", children: [] })],
    ["far over", config(100)],
  ])("fails with the navigation limit: %s", async (_case, value) => {
    await project(path, write(value));
    const error = await compileManifest({ dir }).catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({
      location: `docs/${path}`,
      message: expect.stringContaining(
        "nested too deeply; Wiki navigation can nest up to 32 levels.",
      ),
    });
    expect(classifyCompileFailure(error)).toMatchObject({
      kind: "configuration",
      reason: "nested-too-deeply",
    });
  });

  test("reports a mistake in the innermost group quickly", async () => {
    await project(path, write(config(LIMIT - 1, { type: "group", children: [page] })));
    const started = performance.now();
    await expect(compileManifest({ dir })).rejects.toMatchObject({ location: `docs/${path}` });
    // The message of the schema error doubles with each level, so nothing here may read it.
    expect(performance.now() - started).toBeLessThan(2_500);
  });
});

test.each([
  ["wiki.yaml", 100_000],
  ["wiki.json", 100_000],
])("nesting that would overflow the stack fails safely in %s", async (path, levels) => {
  const nested = "[".repeat(levels) + "]".repeat(levels);
  await project(path, `{"id": "docs", "title": "Docs", "navigation": ${nested}}`);
  await expect(compileManifest({ dir })).rejects.toMatchObject({
    id: "config-parse-failed",
    reason: "nested-too-deeply",
    location: `docs/${path}`,
  });
});
