import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { parseSafeConfigurationYaml } from "./config";
import {
  AssetCompilationError,
  classifyCompileFailure,
  compile,
  compileAssetResources,
  lint,
} from "./index";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const MANIFEST =
  "version: 1\nnamespace: example/project\nsources: [{kind: wiki, config: docs/wiki.yaml}, {kind: collection, config: guides/collection.yaml}]\n";

async function project(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "topik-lone-surrogates-"));
  roots.push(dir);
  for (const [path, content] of Object.entries({
    ".topik.yaml": MANIFEST,
    "docs/wiki.yaml": "id: docs\ntitle: Docs\nnavigation: [index]\n",
    "docs/index.md": "# Docs\n",
    "guides/collection.yaml": "id: guides\ntitle: Guides\n",
    "guides/one.md": '# One\n\n{% callout variant="bad" %}\nText\n{% /callout %}\n',
    ...files,
  })) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

const caught = (promise: Promise<unknown>) => promise.catch((error: unknown) => error);

describe("parseSafeConfigurationYaml", () => {
  test.each([
    ["a high surrogate", String.raw`a: "\uD800"`],
    ["a low surrogate", String.raw`a: "\uDC00"`],
    ["a reversed pair", String.raw`a: "\uDE00\uD83D"`],
    ["an eight-digit escape", String.raw`a: "\U0000D800"`],
    ["a mapping key", String.raw`"\uD800": a`],
    ["a nested key", String.raw`a: [{"\uD800": b}]`],
    ["a list item", String.raw`a: [b, "c\uD800d"]`],
    ["a whole document", String.raw`"\uD800"`],
  ])("rejects %s", (_, raw) => {
    expect(() => parseSafeConfigurationYaml(raw)).toThrow("Lone surrogate");
  });

  test("accepts escaped pairs, and escapes where YAML reads them as text", () => {
    expect(
      parseSafeConfigurationYaml(
        String.raw`{"\uD83D\uDE00": "\uD83D\uDE00 \U0001F600 😀", plain: '\uD800'} # \uD800`,
      ),
    ).toEqual({ "😀": "😀 😀 😀", plain: String.raw`\uD800` });
  });
});

test.each([
  ["a title", String.raw`title: "\uD800"`],
  ["a label", String.raw`labels: {a: "\uD800"}`],
  ["a label key", String.raw`labels: {"\uD800": a}`],
])("%s with a lone surrogate fails at its document", async (_, frontmatter) => {
  const dir = await project({ "docs/index.md": `---\n${frontmatter}\n---\nText\n` });
  const failure = { id: "frontmatter-invalid", location: "docs/index.md", sourceIndex: 0 };
  const error = await caught(compile({ dir }));
  expect(error).toMatchObject(failure);
  expect(classifyCompileFailure(error).kind).toBe("content");
  // The other source is still checked.
  const result = await lint({ dir });
  expect(result.failures).toMatchObject([{ error: failure }]);
  expect(result.diagnostics).toMatchObject([
    { id: "attribute-value-invalid", file: "guides/one.md" },
  ]);
});

test.each([
  ["docs/wiki.yaml", 'id: docs\ntitle: "\\uD800"\nnavigation: [index]\n'],
  ["docs/wiki.json", '{"id": "docs", "title": "\\uD800", "navigation": ["index"]}'],
])("a lone surrogate in %s fails at the configuration", async (path, config) => {
  const dir = await project({
    ".topik.yaml": MANIFEST.replace("docs/wiki.yaml", path),
    [path]: config,
  });
  const failure = { id: "config-parse-failed", location: path, sourceIndex: 0 };
  const error = await caught(compile({ dir }));
  expect(error).toMatchObject(failure);
  expect(classifyCompileFailure(error).kind).toBe("configuration");
  const result = await lint({ dir });
  expect(result.failures).toMatchObject([{ error: failure }]);
  expect(result.diagnostics).toMatchObject([{ file: "guides/one.md" }]);
});

test("a lone surrogate in the manifest makes it invalid", async () => {
  const dir = await project({
    ".topik.yaml": `${MANIFEST}persons: [{id: ada, spec: {name: "\\uD800"}}]\n`,
  });
  const failure = { id: "manifest-invalid", location: ".topik.yaml" };
  expect(await caught(compile({ dir }))).toMatchObject(failure);
  expect(await caught(lint({ dir }))).toMatchObject(failure);
});

test("a supplied resource that JSON cannot hold is an Asset compilation error", async () => {
  const error = await caught(
    compileAssetResources({
      rootDir: await project({}),
      resources: [
        {
          apiVersion: "v1",
          type: "Guide",
          name: "guide",
          spec: {
            title: "\uD800",
            slug: "guide",
            content: { format: "topik", value: "Text\n" },
          },
        },
      ],
      sourcePathsByResource: { "Guide/guide": "docs/guide.md" },
    }),
  );
  expect(error).toBeInstanceOf(AssetCompilationError);
  expect(error).toMatchObject({
    diagnostics: [
      {
        id: "TOPIK_ASSET_SCHEMA_INVALID",
        location: { path: "docs/guide.md", jsonPointer: "/spec/title" },
      },
    ],
  });
});
