import { createProjectAssetNameGenerator } from "@topik/core";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import type { LoaderContext } from "astro/loaders";
import { topikWikiLoader } from "./wiki";

const docsDir = join(import.meta.dirname, "../../../docs");
// Compiling all of docs/ takes a few seconds on a loaded CI runner and grows with the docs.
const DOCS_COMPILE = { timeout: 30_000 };
const wikiPageNamePattern = /^topik-docs-[a-f0-9]{16}$/;
const docsOptions = {
  dir: docsDir,
  name: "astro-docs-fixture",
  assets: {
    generateName: createProjectAssetNameGenerator({
      projectRoot: docsDir,
      projectNamespace: "astro-docs-fixture",
    }),
  },
} as const;
const PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000000500010d0a2db40000000049454e44ae426082",
  "hex",
);

function createMockContext() {
  const entries = new Map<string, { id: string; data: Record<string, unknown>; body?: string }>();
  return {
    store: {
      clear: () => entries.clear(),
      set: (entry: { id: string; data: Record<string, unknown>; body?: string; digest?: string }) =>
        entries.set(entry.id, entry),
    },
    logger: { info: () => {} },
    generateDigest: (data: string) => String(data.length),
    entries,
  } as unknown as LoaderContext & { entries: typeof entries };
}

describe("topikWikiLoader", () => {
  test("returns a loader with the correct name", () => {
    expect(topikWikiLoader(docsOptions).name).toBe(docsOptions.name);
  });

  test("rejects an empty loader name", () => {
    expect(() => topikWikiLoader({ dir: docsDir, name: " " })).toThrow(/loader name/u);
  });

  test(
    "loads content without a manifest or naming callback when there are no local assets",
    DOCS_COMPILE,
    async () => {
      const loader = topikWikiLoader({ dir: docsDir, name: "docs-without-assets" });
      const context = createMockContext();
      await loader.load(context);
      expect(context.entries.size).toBe(11);
      expect(loader.getAssets()).toEqual([]);
    },
  );

  test("loads the self-hosted Topik wiki", DOCS_COMPILE, async () => {
    const loader = topikWikiLoader(docsOptions);
    const context = createMockContext();
    await loader.load(context);

    expect(context.entries.size).toBe(11);
    const home = [...context.entries.values()].find((entry) => entry.data.slug === "");
    expect(home).toMatchObject({
      id: expect.stringMatching(wikiPageNamePattern),
      data: { title: "Topik", wiki: "topik-docs", slug: "" },
    });
    expect(home?.body).toContain("# Topik");
  });

  test("uses the shared resolver for nested documentation routes", DOCS_COMPILE, async () => {
    const loader = topikWikiLoader(docsOptions);
    const context = createMockContext();
    await loader.load(context);

    const slugs = [...context.entries.values()].map((entry) => String(entry.data.slug));
    expect(slugs.sort((a, b) => a.localeCompare(b))).toEqual([
      "",
      "content/autolinks",
      "content/code-presentation",
      "content/content-design",
      "content/rendering",
      "content/templates",
      "resources",
      "resources/assets",
      "resources/manifest",
      "resources/navigation",
      "resources/source-writing",
    ]);
  });

  test("exposes the compiled navigation tree", DOCS_COMPILE, async () => {
    const navigation = await topikWikiLoader(docsOptions).getNavigation();
    expect(navigation).toEqual([
      {
        type: "page",
        page: expect.stringMatching(wikiPageNamePattern),
        slug: "",
        sourcePath: "index",
      },
      {
        type: "group",
        title: "Content",
        slug: "content",
        children: [
          {
            type: "page",
            page: expect.stringMatching(wikiPageNamePattern),
            slug: "content-design",
            sourcePath: "content/content-design",
          },
          {
            type: "page",
            page: expect.stringMatching(wikiPageNamePattern),
            slug: "autolinks",
            sourcePath: "content/autolinks",
          },
          {
            type: "page",
            page: expect.stringMatching(wikiPageNamePattern),
            slug: "templates",
            sourcePath: "content/templates",
          },
          {
            type: "page",
            page: expect.stringMatching(wikiPageNamePattern),
            slug: "code-presentation",
            sourcePath: "content/code-presentation",
          },
          {
            type: "page",
            page: expect.stringMatching(wikiPageNamePattern),
            slug: "rendering",
            sourcePath: "content/rendering",
          },
        ],
      },
      {
        type: "group",
        title: "Resources",
        slug: "resources",
        children: [
          {
            type: "page",
            page: expect.stringMatching(wikiPageNamePattern),
            slug: "",
            sourcePath: "resources/index",
          },
          {
            type: "page",
            page: expect.stringMatching(wikiPageNamePattern),
            slug: "navigation",
            sourcePath: "resources/navigation",
          },
          {
            type: "page",
            page: expect.stringMatching(wikiPageNamePattern),
            slug: "manifest",
            sourcePath: "resources/manifest",
          },
          {
            type: "page",
            page: expect.stringMatching(wikiPageNamePattern),
            slug: "source-writing",
            sourcePath: "resources/source-writing",
          },
          {
            type: "page",
            page: expect.stringMatching(wikiPageNamePattern),
            slug: "assets",
            sourcePath: "resources/assets",
          },
        ],
      },
    ]);
  });

  test("loads shorthand nested index pages with canonical routes and source paths", async () => {
    const dir = await mkdtemp(join(tmpdir(), "topik-astro-wiki-"));
    try {
      await writeFile(
        join(dir, "wiki.yaml"),
        "id: docs\ntitle: Docs\nnavigation:\n  - runtime/index\n  - runtime/next\n",
      );
      await mkdir(join(dir, "runtime"));
      await writeFile(join(dir, "runtime", "index.md"), "# Runtime\n");
      await writeFile(join(dir, "runtime", "next.md"), "# Next\n");

      const loader = topikWikiLoader({
        dir,
        name: "astro-nested-wiki",
        assets: {
          generateName: createProjectAssetNameGenerator({
            projectRoot: dir,
            projectNamespace: "astro-nested-wiki",
          }),
        },
      });
      const context = createMockContext();
      await loader.load(context);

      expect([...context.entries.values()].map((entry) => entry.data.slug)).toEqual([
        "runtime",
        "runtime/next",
      ]);
      expect(await loader.getNavigation()).toEqual([
        {
          type: "page",
          page: expect.stringMatching(/^docs-[a-f0-9]{16}$/),
          slug: "runtime",
          sourcePath: "runtime/index",
        },
        {
          type: "page",
          page: expect.stringMatching(/^docs-[a-f0-9]{16}$/),
          slug: "runtime/next",
          sourcePath: "runtime/next",
        },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("keeps the navigation of same-named loaders over different directories apart", async () => {
    const dirs: string[] = [];
    try {
      const loaders = [];
      for (const page of ["alpha", "beta"]) {
        const dir = await mkdtemp(join(tmpdir(), "topik-astro-wiki-"));
        dirs.push(dir);
        await writeFile(
          join(dir, "wiki.yaml"),
          `id: docs\ntitle: Docs\nnavigation:\n  - ${page}\n`,
        );
        await writeFile(join(dir, `${page}.md`), `# ${page}\n`);
        loaders.push(topikWikiLoader({ dir, name: "astro-shared-name" }));
      }
      for (const loader of loaders) await loader.load(createMockContext());

      const navigations = await Promise.all(loaders.map((loader) => loader.getNavigation()));
      expect(navigations).toMatchObject([[{ slug: "alpha" }], [{ slug: "beta" }]]);
    } finally {
      await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
    }
  });

  test("retains compiler-emitted Asset descriptors and resolves rewritten Wiki content", async () => {
    const dir = await mkdtemp(join(tmpdir(), "topik-astro-wiki-assets-"));
    try {
      await writeFile(join(dir, "wiki.yaml"), "id: docs\ntitle: Docs\nnavigation:\n  - intro\n");
      await writeFile(join(dir, "hero.png"), PNG_BYTES);
      await writeFile(join(dir, "manual.pdf"), "%PDF-1.7\nmanual\n");
      await writeFile(
        join(dir, "intro.md"),
        "# Intro\n\n![Hero](hero.png)\n\n[Manual](manual.pdf)\n",
      );
      const loader = topikWikiLoader({
        dir,
        name: "astro-wiki-assets",
        assets: {
          generateName: createProjectAssetNameGenerator({
            projectRoot: dir,
            projectNamespace: "astro-wiki-assets",
          }),
        },
      });
      const context = createMockContext();

      await loader.load(context);

      const body = [...context.entries.values()][0]?.body ?? "";
      const assets = loader.getAssets();
      expect(assets).toHaveLength(2);
      expect(body.match(/asset:auto-v1-[a-z2-7]{51}[aq]/gu)).toHaveLength(2);
      expect(
        assets.map((asset) => asset.spec.mediaType).sort((a, b) => a.localeCompare(b)),
      ).toEqual(["application/pdf", "image/png"]);
      for (const asset of assets) {
        expect(loader.resolveAsset(asset.name)).toBe(`/${asset.spec.uri}`);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
