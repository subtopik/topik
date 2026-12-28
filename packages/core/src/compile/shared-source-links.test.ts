import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { createContentMemo } from "./content-memo";
import { lint } from "./index";
import { compileManifest } from "./manifest";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "topik-shared-links-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

type Source = [kind: "wiki" | "course" | "collection", config: string];

const wiki = (id: string, ...navigation: string[]) => JSON.stringify({ id, title: id, navigation });
const course = (id: string, ...pages: string[]) =>
  JSON.stringify({
    id,
    title: id,
    slug: id,
    modules: [{ id: `${id}-basics`, title: "Basics", slug: "basics", pages }],
  });
const collection = (id: string, ...include: string[]) =>
  JSON.stringify({ id, title: id, ...(include.length ? { include } : {}) });

async function project(sources: Source[], files: Record<string, string>): Promise<void> {
  const manifest = {
    version: 1,
    namespace: "example/shared",
    sources: sources.map(([kind, config]) => ({ kind, config })),
  };
  for (const [path, text] of Object.entries({
    ".topik.yaml": JSON.stringify(manifest),
    ...files,
  })) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}

/**
 * Compiles in both source orders, requires equal results and maps each page to its targets.
 * Pages are named by the configuration that declares them and their file.
 */
async function targets(
  sources: Source[],
  files: Record<string, string>,
): Promise<Record<string, string[]>> {
  const results = [];
  for (const order of [sources, sources.toReversed()]) {
    await project(order, files);
    const { diagnostics, references, resources, provenance } = await compileManifest({ dir });
    expect(diagnostics).toEqual([]);
    expect(references.every(({ status }) => status === "verified")).toBe(true);
    const labels = new Map(
      provenance.flatMap(({ config, sourcePathsByResource }) =>
        Object.entries(sourcePathsByResource).map(([key, path]) => [key, `${config} ${path}`]),
      ),
    );
    const byPage: Record<string, string[]> = {};
    for (const { resource, reference } of references) {
      const page = resources.find(({ type, name }) => `${type}/${name}` === resource);
      // The compiled content holds the reported reference.
      expect(JSON.stringify(page?.spec)).toContain(`/${reference.name}`);
      (byPage[labels.get(resource)!] ??= []).push(
        labels.get(`${reference.type}/${reference.name}`)!,
      );
    }
    results.push(byPage);
  }
  expect(results[1]).toEqual(results[0]);
  return results[0];
}

async function problems(sources: Source[], files: Record<string, string>): Promise<string[]> {
  const results = [];
  for (const order of [sources, sources.toReversed()]) {
    await project(order, files);
    const { diagnostics } = await compileManifest({ dir, validation: { links: "warning" } });
    results.push(diagnostics.map(({ id, file }) => `${file}: ${id}`));
  }
  expect(results[1]).toEqual(results[0]);
  return results[0];
}

const HREFS = [
  "./two.md",
  "./two",
  "/two.md",
  "./two.md?view=full#details",
  "./two?view=full#details",
];
const FOLDER_HREFS = [
  "./files/",
  "./files",
  "/files/",
  "./files/index.md",
  "./files/index",
  "./files/?view=full#details",
  "./files#details",
];
const linksAndCards = (hrefs: string[]) =>
  hrefs.map((href) => `[Link](${href})\n\n{% card title="Card" href="${href}" /%}\n`).join("\n");
const shared = {
  "one.md": `# One\n\n${linksAndCards([...HREFS, ...FOLDER_HREFS])}`,
  "two.md": "# Two\n\n## Details\n",
  "files/index.md": "# Files\n\n## Details\n",
};
const pages = ["one", "two", "files/index"];
const guides = ["*.md", "files/*.md"];

test.each<[string, Source[], Record<string, string>]>([
  [
    "two Wikis",
    [
      ["wiki", "a.yaml"],
      ["wiki", "b.yaml"],
    ],
    { "a.yaml": wiki("a", ...pages), "b.yaml": wiki("b", ...pages) },
  ],
  [
    "two collections",
    [
      ["collection", "a.yaml"],
      ["collection", "b.yaml"],
    ],
    { "a.yaml": collection("a", ...guides), "b.yaml": collection("b", ...guides) },
  ],
  [
    // A Course page needs an ID of its own, so only one Course can read a file.
    "a Wiki, a Course and a collection",
    [
      ["wiki", "a.yaml"],
      ["course", "b.yaml"],
      ["collection", "c.yaml"],
    ],
    {
      "a.yaml": wiki("a", ...pages),
      "b.yaml": course("b", ...pages),
      "c.yaml": collection("c", ...guides),
      ...Object.fromEntries(
        Object.entries(shared).map(([path, text], index) => [
          path,
          `---\nid: page-${index}\ntitle: Page\nslug: page-${index}\n---\n${text}`,
        ]),
      ),
    },
  ],
])("%s that read the same files link within themselves", async (_name, sources, files) => {
  expect(await targets(sources, { ...shared, ...files })).toEqual(
    Object.fromEntries(
      sources.map(([, config]) => [
        `${config} one.md`,
        [
          ...HREFS.flatMap(() => Array(2).fill(`${config} two.md`)),
          ...FOLDER_HREFS.flatMap(() => Array(2).fill(`${config} files/index.md`)),
        ],
      ]),
    ),
  );
});

const twoWikis: Source[] = [
  ["wiki", "a.yaml"],
  ["wiki", "docs/b.yaml"],
];

test("sources in nested directories keep to their own pages", async () => {
  expect(
    await targets(twoWikis, {
      "a.yaml": wiki("a", "docs/one", "docs/two"),
      "docs/b.yaml": wiki("b", "one", "two"),
      "docs/one.md": "# One\n\n[Two](./two.md)\n\n[Self](./one.md#one)\n",
      "docs/two.md": "# Two\n",
    }),
  ).toEqual({
    "a.yaml docs/one.md": ["a.yaml docs/two.md", "a.yaml docs/one.md"],
    "docs/b.yaml docs/one.md": ["docs/b.yaml docs/two.md", "docs/b.yaml docs/one.md"],
  });
});

test("the own landing page wins over another source's in the same folder", async () => {
  expect(
    await targets(twoWikis, {
      "a.yaml": wiki("a", "home", "docs/index"),
      "docs/b.yaml": wiki("b", "readme"),
      "home.md": "# Home\n\n[Docs](./docs/)\n\n[Readme](./docs/readme.md)\n",
      "docs/index.md": "# Index\n",
      "docs/readme.md": "# Readme\n",
    }),
  ).toEqual({ "a.yaml home.md": ["a.yaml docs/index.md", "docs/b.yaml docs/readme.md"] });
});

test("a page that only one other source reads stays a target", async () => {
  expect(
    await targets(twoWikis, {
      "a.yaml": wiki("a", "home"),
      "docs/b.yaml": wiki("b", "index", "two"),
      "home.md": "# Home\n\n[Two](./docs/two.md)\n\n[Two](./docs/two)\n\n[Docs](./docs/)\n",
      "docs/index.md": "# Docs\n",
      "docs/two.md": "# Two\n",
    }),
  ).toEqual({
    "a.yaml home.md": [
      "docs/b.yaml docs/two.md",
      "docs/b.yaml docs/two.md",
      "docs/b.yaml docs/index.md",
    ],
  });
});

test("a page that several other sources read is ambiguous in every form", async () => {
  const sources: Source[] = [
    ["wiki", "home/wiki.yaml"],
    ["wiki", "a.yaml"],
    ["collection", "docs/b.yaml"],
  ];
  const hrefs = ["../docs/two.md", "../docs/two", "../docs/files/", "../docs/files/index.md#files"];
  const files = {
    "home/wiki.yaml": wiki("home", "start"),
    "a.yaml": wiki("a", "docs/two", "docs/files/index"),
    "docs/b.yaml": collection("b", ...guides),
    "home/start.md": `# Start\n\n${linksAndCards(hrefs)}`,
    "docs/two.md": "# Two\n",
    "docs/files/index.md": "# Files\n",
  };
  expect(await problems(sources, files)).toEqual(
    hrefs.flatMap(() => Array(2).fill("home/start.md: link-reference-ambiguous")),
  );
  // The advice in the message works.
  expect(
    await targets(sources, { ...files, "home/start.md": "# Start\n\n[Two](ref://guide/b-two)\n" }),
  ).toEqual({ "home/wiki.yaml home/start.md": ["docs/b.yaml docs/two.md"] });
});

test("two pages of the own source that share a stem are ambiguous", async () => {
  expect(
    await problems([["collection", "a.yaml"]], {
      "a.yaml": collection("a"),
      "home.md": "# Home\n\n[Two](./two)\n\n[Two](./two.md)\n",
      "two.md": "---\nid: first\n---\n# Two\n",
      "two.mdx": "---\nid: second\n---\n# Two\n",
    }),
  ).toEqual(["home.md: link-reference-ambiguous"]);
});

test("fragments are checked on the page of the own source", async () => {
  // Only the landing page of the second Wiki has the heading.
  const files = {
    "a.yaml": wiki("a", "home", "docs/index"),
    "docs/b.yaml": wiki("b", "readme"),
    "home.md": "# Home\n\n[Docs](./docs/#setup)\n",
    "docs/index.md": "# Index\n",
    "docs/readme.md": "# Readme\n\n## Setup\n",
  };
  expect(await problems(twoWikis, files)).toEqual(["home.md: link-fragment-not-found"]);
  expect(await problems(twoWikis, { ...files, "docs/index.md": "# Setup\n" })).toEqual([]);
});

test("lint and a memo kept across compilations agree with a fresh compilation", async () => {
  await project(
    [
      ["wiki", "a.yaml"],
      ["wiki", "b.yaml"],
    ],
    { "a.yaml": wiki("a", ...pages), "b.yaml": wiki("b", ...pages), ...shared },
  );
  expect(await lint({ dir })).toMatchObject({ diagnostics: [] });
  const fresh = await compileManifest({ dir });
  const contentMemo = createContentMemo();
  for (let run = 0; run < 2; run++) {
    const { resources, references } = await compileManifest({ dir, contentMemo });
    expect({ resources, references }).toEqual({
      resources: fresh.resources,
      references: fresh.references,
    });
    contentMemo.prune();
  }
});

test("lint finds the own page when its content is invalid", async () => {
  await project(
    [
      ["wiki", "a.yaml"],
      ["wiki", "b.yaml"],
    ],
    {
      "a.yaml": wiki("a", "one", "two"),
      "b.yaml": wiki("b", "one", "two"),
      "one.md": "# One\n\n[Two](./two.md)\n",
      "two.md": "# Two\n\n<div>raw</div>\n",
    },
  );
  const { diagnostics } = await lint({ dir });
  expect(diagnostics.length).toBeGreaterThan(0);
  expect(diagnostics.filter(({ id }) => id.startsWith("link-"))).toEqual([]);
});
