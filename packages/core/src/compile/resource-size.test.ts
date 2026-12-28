import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CONTENT_LIMITS } from "@topik/content";
import { afterEach, expect, test } from "vite-plus/test";
import { TOPIK_ASSET_LIMITS } from "../assets/constants";
import { TOPIK_MANIFEST_LIMITS } from "../config/manifest";
import {
  classifyCompileFailure,
  compile,
  compileAssetResources,
  lint,
  publicCompileErrorMessage,
} from "./index";

const roots: string[] = [];
const originalLimit = TOPIK_ASSET_LIMITS.maxResourceBytes;
afterEach(async () => {
  setResourceLimit(originalLimit);
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** Reaching the real limit takes a navigation of tens of thousands of page files. */
function setResourceLimit(bytes: number): void {
  (TOPIK_ASSET_LIMITS as { maxResourceBytes: number }).maxResourceBytes = bytes;
}

async function project(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "topik-resource-size-"));
  roots.push(dir);
  for (const [path, content] of Object.entries({
    ".topik.yaml":
      "version: 1\nnamespace: example/project\nsources: [{kind: wiki, config: docs/wiki.yaml}]",
    "docs/wiki.yaml": "id: docs\ntitle: Docs\nnavigation: [index]",
    "docs/index.md": "# Docs\n",
    ...files,
  })) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

test("the resource limit covers the most that JSON can write for an admitted document", () => {
  expect(TOPIK_ASSET_LIMITS.maxResourceBytes).toBeGreaterThan(
    6 * CONTENT_LIMITS.sourceLength + 2 * 8 * TOPIK_MANIFEST_LIMITS.maxBytes,
  );
  expect(publicCompileErrorMessage("resource-too-large")).toContain(
    `${TOPIK_ASSET_LIMITS.maxResourceBytes / 1_048_576} MiB`,
  );
});

// U+0001 is one byte in the source and six in JSON.
const controls = `${"\u0001".repeat(99)}\n`;
test.each([
  ["multi-byte text", "文字".repeat(180_000)],
  ["quotes in code", `\`\`\`\n${`${'"a"'.repeat(30)}\n`.repeat(7_000)}\`\`\`\n`],
  [
    "control characters in code and frontmatter",
    `---\nlabels:\n  note: ${"\u0001".repeat(1_048_000)}\n---\n\`\`\`\n${controls.repeat(9_999)}\`\`\`\n`,
  ],
])("compiles and lints a document that is over 1 MiB as JSON: %s", async (_, source) => {
  const dir = await project({ "docs/index.md": source });
  const { materialization } = await compile({ dir });
  const page = materialization.resources.find(({ resource }) => resource.startsWith("WikiPage/"));
  expect(page?.size).toBeGreaterThan(TOPIK_ASSET_LIMITS.maxDescriptorBytes);
  expect(await lint({ dir })).toEqual({ diagnostics: [], failures: [] });
});

test("compiles and lints a Wiki whose navigation is over 1 MiB as JSON", async () => {
  const group = `{type: group, title: ${"a".repeat(256)}}`;
  const dir = await project({
    "docs/wiki.yaml": `id: docs\ntitle: Docs\nnavigation: [index, ${Array(3_500).fill(group).join(", ")}]`,
  });
  const { materialization } = await compile({ dir });
  const wiki = materialization.resources.find(({ resource }) => resource === "Wiki/docs");
  expect(wiki?.size).toBeGreaterThan(TOPIK_ASSET_LIMITS.maxDescriptorBytes);
  expect(await lint({ dir })).toEqual({ diagnostics: [], failures: [] });
});

test("a Wiki over the limit fails at its configuration", async () => {
  const dir = await project({});
  const { materialization } = await compile({ dir });
  const wiki = materialization.resources.find(({ resource }) => resource === "Wiki/docs")!;

  setResourceLimit(wiki.size);
  await expect(compile({ dir })).resolves.toBeDefined();

  setResourceLimit(wiki.size - 1);
  const failure = {
    id: "resource-too-large",
    location: "docs/wiki.yaml",
    field: "navigation",
    sourceIndex: 0,
  };
  const error: unknown = await compile({ dir }).catch((reason: unknown) => reason);
  expect(error).toMatchObject(failure);
  expect(classifyCompileFailure(error).kind).toBe("configuration");
  expect((await lint({ dir })).failures).toMatchObject([{ error: failure }]);
});

test("a supplied document over the limit fails at its source file", async () => {
  setResourceLimit(1_000);
  const error: unknown = await compileAssetResources({
    rootDir: await project({}),
    resources: [
      {
        apiVersion: "v1",
        type: "Guide",
        name: "guide",
        spec: {
          title: "Guide",
          slug: "guide",
          content: { format: "other", value: "x".repeat(1_000) },
        },
      },
    ],
    sourcePathsByResource: { "Guide/guide": "docs/guide.md" },
  }).catch((reason: unknown) => reason);
  expect(error).toMatchObject({ id: "resource-too-large", location: "docs/guide.md" });
  expect(classifyCompileFailure(error).kind).toBe("content");
});

test("a supplied Wiki over the limit is a configuration failure", async () => {
  setResourceLimit(100);
  const error: unknown = await compileAssetResources({
    rootDir: await project({}),
    resources: [{ apiVersion: "v1", type: "Wiki", name: "docs", spec: { title: "x".repeat(100) } }],
    sourcePathsByResource: {},
  }).catch((reason: unknown) => reason);
  expect(error).toMatchObject({ id: "resource-too-large", field: "navigation" });
  expect(classifyCompileFailure(error).kind).toBe("configuration");
});
