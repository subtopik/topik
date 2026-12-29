import { chmod, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test } from "vite-plus/test";
import { analyzeTopikContent } from "@topik/content";
import { compileManifest } from "./manifest";
import { compileGuides } from "./guide";
import { compileWiki } from "./wiki";
import { compileCourse } from "./course";
import type { CompileResourceReferenceTarget } from "./links";
import { createProjectAssetNameGenerator } from "./asset-names";

const roots: string[] = [];
async function fixture(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), "topik-resource-links-"));
  roots.push(dir);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
const manifest = JSON.stringify({
  version: 1,
  namespace: "example/references",
  sources: [
    { kind: "wiki", config: "docs/wiki.yaml" },
    { kind: "collection", config: "guides/collection.yaml" },
  ],
});
const wikiConfig =
  "id: docs\ntitle: Docs\nnavigation:\n  - type: page\n    slug: overview\n    source: pages/start\n";
const guideConfig = "id: training\ntitle: Training\n";

test("compiles links across declared Wiki and Guide sources using names rather than routes", async () => {
  const authoredWiki =
    '---\nid: overview-page\n---\n# Overview\n\n[Install](../../guides/install.md?view=a%20b&view=c#setup)\n\n{% card title="Install card" href="../../guides/install.md#setup" /%}\n';
  const authoredGuide =
    "---\nid: installation-guide\nslug: getting-started\ntitle: Installation\n---\n# Installation\n\n## Setup\n\n[Overview](../docs/pages/start.md#overview)\n";
  const dir = await fixture({
    ".topik.yaml": manifest,
    "docs/wiki.yaml": wikiConfig,
    "docs/pages/start.md": authoredWiki,
    "guides/collection.yaml": guideConfig,
    "guides/install.md": authoredGuide,
  });
  const result = await compileManifest({ dir });
  const page = result.resources.find((resource) => resource.type === "WikiPage")!;
  const guide = result.resources.find((resource) => resource.type === "Guide")!;
  expect(page.spec.content.value).toContain(
    "ref://guide/installation-guide?view=a%20b&view=c#setup",
  );
  expect(page.spec.content.value).toContain('href="ref://guide/installation-guide#setup"');
  expect(guide.spec.content.value).toContain("ref://wiki-page/overview-page#overview");
  expect(result.references).toHaveLength(3);
  expect(result.references.map((reference) => reference.status)).toEqual([
    "verified",
    "verified",
    "verified",
  ]);
  expect(
    result.references.find((reference) => reference.href.startsWith("../../guides/install.md?")),
  ).toMatchObject({
    resource: "WikiPage/overview-page",
    sourcePath: "docs/pages/start.md",
    href: "../../guides/install.md?view=a%20b&view=c#setup",
    reference: {
      type: "Guide",
      name: "installation-guide",
      search: "?view=a%20b&view=c",
      hash: "setup",
    },
  });
  expect(result.payloads).toEqual([]);
  expect(await readFile(join(dir, "docs/pages/start.md"), "utf8")).toBe(authoredWiki);
  expect(await readFile(join(dir, "guides/install.md"), "utf8")).toBe(authoredGuide);
  const reversed = JSON.parse(manifest) as { sources: unknown[] };
  reversed.sources.reverse();
  await writeFile(join(dir, ".topik.yaml"), JSON.stringify(reversed));
  const reordered = await compileManifest({ dir });
  expect(reordered.resources).toEqual(result.resources);
  expect(reordered.references).toEqual(result.references);
});

test("standalone Guide compilation rewrites inline and reference links while preserving ordinary URLs", async () => {
  const dir = await fixture({
    "collection.yaml": guideConfig,
    "intro.md":
      '---\nid: introduction\nslug: start-here\ntitle: Introduction\n---\n# Introduction\n\n[Install][install]\n[External](https://example.com/install.md)\n[Web route](/app/help)\n[Local](#introduction)\n\n[install]: ./install.mdx#setup "Installation"\n',
    "install.mdx": "---\nid: installation\nslug: public-install\ntitle: Install\n---\n# Setup\n",
  });
  const result = await compileGuides({ dir });
  const introduction = result.resources.find((resource) => resource.name === "introduction")!;
  expect(introduction.spec).toMatchObject({
    content: { value: expect.stringContaining("[install]: ref://guide/installation#setup") },
  });
  const value = result.resources.find((resource) => resource.name === "introduction");
  if (value?.type !== "Guide") throw new Error("Expected the introduction Guide");
  expect(value.spec.content.value).toContain("https://example.com/install.md");
  expect(value.spec.content.value).toContain("/app/help");
  expect(value.spec.content.value).toContain("(#introduction)");
  expect(result.references).toMatchObject([{ href: "./install.mdx#setup", status: "verified" }]);
});

test("declared Course pages participate in cross-kind links, cards and portable target validation", async () => {
  const projectManifest = JSON.parse(manifest) as { sources: unknown[] };
  projectManifest.sources.push({ kind: "course", config: "lessons/course.yaml" });
  const dir = await fixture({
    ".topik.yaml": JSON.stringify(projectManifest),
    "docs/wiki.yaml": wikiConfig,
    "docs/pages/start.md":
      "---\nid: overview-page\n---\n# Overview\n\n[Lesson](../../lessons/next.md?view=full#setup)\n",
    "guides/collection.yaml": guideConfig,
    "guides/install.md":
      '---\nid: installation-guide\nslug: install\n---\n# Install\n\n{% card title="Lesson" href="../lessons/next.md#setup" /%}\n',
    "lessons/course.yaml":
      "id: lessons\ntitle: Lessons\nslug: learn\nmodules: [{id: basics, title: Basics, slug: basics, pages: [intro, next]}]\n",
    "lessons/intro.md":
      "---\nid: introduction\ntitle: Intro\nslug: intro\n---\n# Intro\n\n[Next](./next.md#setup)\n\n[Route](/basics/next#setup)\n\n[Guide](../guides/install.md#install)\n",
    "lessons/next.md":
      "---\nid: lesson-page\ntitle: Next\nslug: next\n---\n# Setup\n\n[Overview](../docs/pages/start.md#overview)\n",
  });
  const result = await compileManifest({ dir });
  expect(result.references).toHaveLength(6);
  expect(result.references.every(({ status }) => status === "verified")).toBe(true);
  expect(
    result.references.filter(({ reference }) => reference.type === "CoursePage"),
  ).toMatchObject([
    { href: "./next.md#setup", reference: { name: "lesson-page", hash: "setup" } },
    { href: "/basics/next#setup", reference: { name: "lesson-page", hash: "setup" } },
    { kind: "card", reference: { name: "lesson-page", hash: "setup" } },
    { reference: { name: "lesson-page", search: "?view=full", hash: "setup" } },
  ]);
  const intro = result.resources.find(
    (resource) => resource.type === "CoursePage" && resource.name === "introduction",
  );
  if (intro?.type !== "CoursePage") throw new Error("Expected the introduction Course page");
  expect(analyzeTopikContent(intro.spec.content.value).links.map(({ href }) => href)).toEqual([
    "ref://course-page/lesson-page#setup",
    "ref://course-page/lesson-page#setup",
    "ref://guide/installation-guide#install",
  ]);
  expect(await readFile(join(dir, "lessons/intro.md"), "utf8")).toContain("./next.md#setup");
  expect(result.payloads).toEqual([]);
});

test("Course links and cards resolve dotted logical source aliases with query and fragment", async () => {
  const href = "./next.v1?view=full#next";
  const dir = await fixture({
    "course.yaml":
      "id: lessons\ntitle: Lessons\nslug: lessons\nmodules: [{id: basics, title: Basics, slug: basics, pages: [home, next.v1]}]\n",
    "home.md": `---\nid: home\ntitle: Home\nslug: home\n---\n# Home\n\n[Next](${href})\n\n{% card title="Next" href="${href}" /%}\n`,
    "next.v1.md": "---\nid: next-page\ntitle: Next\nslug: next\n---\n# Next\n",
  });
  const result = await compileCourse({ dir });
  const home = result.resources.find((resource) => resource.name === "home");
  if (home?.type !== "CoursePage") throw new Error("Expected the home Course page");
  expect(
    analyzeTopikContent(home.spec.content.value).links.map(({ kind, href }) => ({ kind, href })),
  ).toEqual([
    { kind: "link", href: "ref://course-page/next-page?view=full#next" },
    { kind: "card", href: "ref://course-page/next-page?view=full#next" },
  ]);
  expect(result.references).toMatchObject([
    {
      kind: "link",
      href,
      reference: { type: "CoursePage", name: "next-page", search: "?view=full", hash: "next" },
      status: "verified",
    },
    { kind: "card", href, reference: { name: "next-page" }, status: "verified" },
  ]);
  expect(result.diagnostics).toEqual([]);
  expect(result.payloads).toEqual([]);
});

test.each(["error", "warning", "off"] as const)(
  "Course links retain opaque queries with %s validation",
  async (links) => {
    const queries = ["?q=%E9", "?discount=25%", "?q=%zz", "?q=%FF&q=a+b&path=%2f"];
    const hrefs = queries.flatMap((query) => [
      `./next.md${query}#next`,
      `/basics/next${query}#next`,
    ]);
    const body = hrefs
      .flatMap((href) => [`[Next](${href})`, `{% card title="Next" href="${href}" /%}`])
      .join("\n\n");
    const dir = await fixture({
      "course.yaml":
        "id: lessons\ntitle: Lessons\nslug: lessons\nmodules: [{id: basics, title: Basics, slug: basics, pages: [home, next]}]\n",
      "home.md": `---\nid: home\ntitle: Home\nslug: home\n---\n# Home\n\n${body}\n`,
      "next.md": "---\nid: target\ntitle: Next\nslug: next\n---\n# Next\n",
    });
    const result = await compileCourse({ dir, validation: { links } });
    expect(result.diagnostics).toEqual([]);
    expect(result.references.map(({ href }) => href)).toEqual(
      hrefs.flatMap((href) => [href, href]),
    );
    expect(result.references.every(({ status }) => status === "verified")).toBe(true);
    const home = result.resources.find((resource) => resource.name === "home");
    if (home?.type !== "CoursePage") throw new Error("Expected the home Course page");
    expect(analyzeTopikContent(home.spec.content.value).links.map(({ href }) => href)).toEqual(
      queries.flatMap((query) => Array<string>(4).fill(`ref://course-page/target${query}#next`)),
    );
  },
);

test("Course dotted folders select their landing while explicit Markdown selects the same-stem page", async () => {
  const href = "./next.v1?view=full#next";
  const dir = await fixture({
    "course.yaml":
      "id: lessons\ntitle: Lessons\nslug: lessons\nmodules: [{id: basics, title: Basics, slug: basics, pages: [home, next.v1, next.v1/index]}]\n",
    "home.md": `---\nid: home\ntitle: Home\nslug: home\n---\n# Home\n\n[Directory](${href})\n\n{% card title="Next" href="${href}" /%}\n\n[Page](./next.v1.md#next)\n`,
    "next.v1.md": "---\nid: next-page\ntitle: Next\nslug: next\n---\n# Next\n",
    "next.v1/index.md": "---\nid: landing\ntitle: Landing\nslug: landing\n---\n# Next\n",
  });
  const result = await compileCourse({ dir });
  const home = result.resources.find((resource) => resource.name === "home");
  if (home?.type !== "CoursePage") throw new Error("Expected the home Course page");
  expect(
    analyzeTopikContent(home.spec.content.value).links.map(({ kind, href }) => ({ kind, href })),
  ).toEqual([
    { kind: "link", href: "ref://course-page/landing?view=full#next" },
    { kind: "card", href: "ref://course-page/landing?view=full#next" },
    { kind: "link", href: "ref://course-page/next-page#next" },
  ]);
  expect(result.references).toMatchObject([
    { kind: "link", href, reference: { name: "landing" }, status: "verified" },
    { kind: "card", href, reference: { name: "landing" }, status: "verified" },
    {
      kind: "link",
      href: "./next.v1.md#next",
      reference: { name: "next-page" },
      status: "verified",
    },
  ]);
  expect(result.diagnostics).toEqual([]);
  expect(result.payloads).toEqual([]);
});

test("normalizes authored refs and records unknown references for application resolution", async () => {
  const dir = await fixture({
    "collection.yaml": guideConfig,
    "intro.md":
      "---\nid: introduction\nslug: intro\ntitle: Introduction\n---\n# Introduction\n\n[Self](REF://GUIDE/%69ntroduction#introduction)\n[Elsewhere](ref://wiki-page/remote-page?mode=full#details)\n",
  });
  const result = await compileGuides({ dir });
  const guide = result.resources.find((resource) => resource.type === "Guide")!;
  expect(guide.spec.content.value).toContain("ref://guide/introduction#introduction");
  expect(result.references.map(({ status }) => status)).toEqual(["verified", "deferred"]);
});

test.each([1, 8192])(
  "normalizes source links with %i repeated separators and trailing slashes",
  async (count) => {
    const slashes = "/".repeat(count);
    const href = `.${slashes}install.md${slashes}?view=full#setup`;
    const dir = await fixture({
      "collection.yaml": guideConfig,
      "intro.md": `---\nid: introduction\nslug: intro\ntitle: Introduction\n---\n# Introduction\n\n[Install](${href})\n`,
      "install.md": "---\nid: installation\nslug: install\ntitle: Install\n---\n# Setup\n",
    });
    const result = await compileGuides({ dir });
    const introduction = result.resources.find((resource) => resource.name === "introduction")!;
    expect(introduction.spec).toMatchObject({
      content: { value: expect.stringContaining("ref://guide/installation?view=full#setup") },
    });
    expect(result.references).toMatchObject([{ href, status: "verified" }]);
    expect(result.diagnostics).toEqual([]);
  },
);

test("validates authored local resource fragments and keeps warning status explicit", async () => {
  const dir = await fixture({
    "collection.yaml": guideConfig,
    "intro.md":
      "---\nid: introduction\nslug: intro\ntitle: Introduction\n---\n# Introduction\n\n[Self](ref://guide/introduction#missing)\n",
  });
  await expect(compileGuides({ dir })).rejects.toMatchObject({
    diagnostics: [expect.objectContaining({ id: "link-fragment-not-found", file: "intro.md" })],
  });
  const warning = await compileGuides({ dir, validation: { links: "warning" } });
  expect(warning.references[0].status).toBe("invalid");
  expect(warning.diagnostics[0]).toMatchObject({ id: "link-fragment-not-found", level: "warning" });
});

test("warns when a link targets a generated ID that depends on heading position", async () => {
  const dir = await fixture({
    "collection.yaml": guideConfig,
    "intro.md": [
      "---\nid: introduction\nslug: intro\ntitle: Introduction\n---\n# Introduction",
      "[Second setup](#setup-1)",
      "[Pinned](#pinned)",
      "[Other page](./install.md#setup)",
      "[Unique](./install.md#usage)",
      "## Setup",
      "## Setup",
      "## Setup {% #pinned %}",
    ].join("\n\n"),
    "install.md":
      "---\nid: installation\nslug: install\ntitle: Install\n---\n# Install\n\n## Setup\n\n## Usage\n\n## Setup\n",
  });
  // A positional link still resolves, so it warns even where broken links are errors.
  const result = await compileGuides({ dir });
  expect(result.diagnostics).toEqual([
    expect.objectContaining({
      id: "link-fragment-positional",
      level: "warning",
      file: "intro.md",
      lines: [8],
    }),
    expect.objectContaining({
      id: "link-fragment-positional",
      level: "warning",
      file: "intro.md",
      lines: [12],
    }),
  ]);
  expect(result.references.map(({ status }) => status)).toEqual(["verified", "verified"]);
  const off = await compileGuides({ dir, validation: { links: "off" } });
  expect(off.diagnostics).toEqual([]);
});

test("links can target accordions, with the same checks as headings", async () => {
  const accordion = (title: string, id = "") =>
    `{% accordion title="${title}"${id ? ` id="${id}"` : ""} %}\nBody\n{% /accordion %}`;
  const dir = await fixture({
    "collection.yaml": guideConfig,
    "intro.md": [
      "---\nid: introduction\nslug: intro\ntitle: Introduction\n---\n# Introduction",
      "[Grading](#grading)",
      "[Retakes](./faq.md#retakes)",
      "[Second FAQ](./faq.md#faq-1)",
      "[Missing](./faq.md#missing)",
      accordion("Grading"),
    ].join("\n\n"),
    "faq.md": [
      "---\nid: faq\nslug: faq\ntitle: FAQ\n---\n# FAQ",
      accordion("Retakes", "retakes"),
      accordion("FAQ"),
    ].join("\n\n"),
  });
  const result = await compileGuides({ dir, validation: { links: "warning" } });
  expect(result.diagnostics.map(({ id, lines }) => [id, lines])).toEqual([
    ["link-fragment-positional", [12]],
    ["link-fragment-not-found", [14]],
  ]);
  expect(result.references.map(({ status }) => status)).toEqual([
    "verified",
    "verified",
    "invalid",
  ]);
});

test("supplied target catalogues validate explicit external references without importing source files", async () => {
  const dir = await fixture({
    "collection.yaml": guideConfig,
    "intro.md":
      "---\nid: introduction\nslug: intro\ntitle: Introduction\n---\n# Introduction\n\n[External](ref://wiki-page/external#details)\n[No metadata](ref://guide/other#setup)\n[No fragment](ref://guide/other)\n[Lesson](ref://course-page/external#setup)\n",
  });
  const result = await compileGuides({
    dir,
    referenceTargets: [
      { type: "WikiPage", name: "external", headings: ["details"] },
      { type: "Guide", name: "other" },
      { type: "CoursePage", name: "external", headings: ["setup"] },
    ],
  });
  expect(result.references.map(({ status }) => status)).toEqual([
    "verified",
    "deferred",
    "verified",
    "verified",
  ]);
  expect(result.resources).toHaveLength(1);
  await expect(
    compileGuides({
      dir,
      referenceTargets: [{ type: "WikiPage", name: "external", headings: [] }],
    }),
  ).rejects.toMatchObject({
    diagnostics: [expect.objectContaining({ id: "link-fragment-not-found" })],
  });
});

test("supplied duplicate targets are ambiguous and actual local resources remain authoritative", async () => {
  const dir = await fixture({
    "collection.yaml": guideConfig,
    "intro.md":
      "---\nid: introduction\nslug: intro\ntitle: Introduction\n---\n# Introduction\n\n[Self](ref://guide/introduction#introduction)\n[External](ref://guide/other)\n",
  });
  const result = await compileGuides({
    dir,
    validation: { links: "warning" },
    referenceTargets: [
      { type: "Guide", name: "introduction", headings: [] },
      { type: "Guide", name: "other" },
      { type: "Guide", name: "other" },
    ],
  });
  expect(result.references.map(({ status }) => status)).toEqual(["verified", "invalid"]);
  expect(result.diagnostics).toMatchObject([{ id: "link-reference-ambiguous", level: "warning" }]);
});

test("rejects undeclared source-file links instead of packaging their Markdown as Assets", async () => {
  const dir = await fixture({
    "wiki.yaml": "id: docs\ntitle: Docs\nnavigation: [start]\n",
    "start.md": "---\nid: start-page\n---\n# Start\n\n[Undeclared](./private.md)\n",
    "private.md": "# Private source\n",
  });
  await expect(compileWiki({ dir })).rejects.toMatchObject({
    diagnostics: [expect.objectContaining({ id: "link-page-not-found" })],
  });
});

test.each(["warning", "off"] as const)(
  "links: %s does not publish an undeclared Markdown file as a download",
  async (links) => {
    const dir = await fixture({
      ".topik.yaml": manifest,
      "docs/wiki.yaml": wikiConfig,
      "docs/pages/start.md":
        "# Overview\n\n[A](draft.md) [B](draft.MDX) [C](draft.markdown) [D](notes.txt)\n",
      "docs/pages/draft.md": "# Draft\n",
      "docs/pages/draft.MDX": "# Draft\n",
      "docs/pages/draft.markdown": "# Draft\n",
      "docs/pages/notes.txt": "Notes",
      "guides/collection.yaml": guideConfig,
      "guides/install.md": "# Install\n",
    });
    const result = await compileManifest({ dir, validation: { links } });
    expect(result.payloads).toHaveLength(1);
    const page = result.resources.find((resource) => resource.type === "WikiPage");
    expect(page?.spec.content.value).toMatch(
      /^# Overview\n\n\[A\]\(draft\.md\) \[B\]\(draft\.MDX\) \[C\]\(draft\.markdown\) \[D\]\(asset:/,
    );
    expect(result.diagnostics.map(({ id }) => id)).toEqual(
      links === "off" ? [] : Array(3).fill("link-page-not-found"),
    );
  },
);

test("standalone compilation reports invalid content before links to that page", async () => {
  const invalid = "---\nid: b\nslug: b\ntitle: B\n---\n{% unknown /%}\n";
  const page = "---\nid: a\nslug: a\ntitle: A\n---\n[B](b.md) [Bare](b) [Gone](gone.md)\n";
  const wiki = await fixture({
    "wiki.yaml": "id: docs\ntitle: Docs\nnavigation: [a, b]\n",
    "a.md": page,
    "b.md": invalid,
  });
  const course = await fixture({
    "course.yaml":
      "id: docs\ntitle: Docs\nslug: docs\nmodules: [{id: m, title: M, slug: m, pages: [a, b]}]\n",
    "a.md": page,
    "b.md": invalid,
  });
  const guides = await fixture({
    "collection.yaml": "id: docs\ntitle: Docs\n",
    "a.md": page,
    "b.md": invalid,
  });
  for (const compile of [
    () => compileWiki({ dir: wiki }),
    () => compileCourse({ dir: course }),
    () => compileGuides({ dir: guides }),
  ])
    await expect(compile()).rejects.toMatchObject({
      // The missing page is still reported; links to the invalid page wait for its content.
      diagnostics: [
        { id: "tag-undefined", file: "b.md" },
        { id: "link-page-not-found", file: "a.md" },
      ],
    });
  // An image needs a name generator, which must not be the only thing reported either.
  for (const dir of [wiki, course, guides])
    await writeFile(join(dir, "a.md"), page.replace("[Gone](gone.md)", "![Image](test.png)"));
  for (const compile of [
    () => compileWiki({ dir: wiki }),
    () => compileCourse({ dir: course }),
    () => compileGuides({ dir: guides }),
  ])
    await expect(compile()).rejects.toMatchObject({
      diagnostics: [{ id: "tag-undefined", file: "b.md" }],
    });
});

test("broken cross-resource fragments report the linking project-relative source", async () => {
  const dir = await fixture({
    ".topik.yaml": manifest,
    "docs/wiki.yaml": wikiConfig,
    "docs/pages/start.md":
      "---\nid: overview-page\n---\n# Overview\n\n[Install](../../guides/install.md#missing)\n",
    "guides/collection.yaml": guideConfig,
    "guides/install.md": "---\nid: installation\nslug: install\ntitle: Install\n---\n# Setup\n",
  });
  await expect(compileManifest({ dir })).rejects.toMatchObject({
    diagnostics: [
      expect.objectContaining({ id: "link-fragment-not-found", file: "docs/pages/start.md" }),
    ],
  });
});

test.each([
  { case: "non-array catalogue", value: {} },
  { case: "null entry", value: [null] },
  { case: "unknown kind", value: [{ type: "Wiki", name: "other" }] },
  { case: "invalid name", value: [{ type: "Guide", name: "credential-secret/other" }] },
  { case: "substring headings", value: [{ type: "Guide", name: "other", headings: "setupXYZ" }] },
  { case: "non-array headings", value: [{ type: "Guide", name: "other", headings: 123 }] },
  { case: "non-string heading", value: [{ type: "Guide", name: "other", headings: ["setup", 1] }] },
])("rejects malformed supplied resource catalogues: $case", async ({ value }) => {
  const dir = await fixture({
    "collection.yaml": "id: training\ntitle: Training\n",
    "intro.md": "# Introduction\n\n[External](ref://guide/other#setup)\n",
  });
  await expect(
    compileGuides({ dir, referenceTargets: value as readonly CompileResourceReferenceTarget[] }),
  ).rejects.toMatchObject({
    name: "PublicCompileError",
    id: "reference-targets-invalid",
    message: "Resource reference target catalogue is invalid.",
  });
});

test("distinguishes declared Markdown extensions and diagnoses an absent exact source", async () => {
  const dir = await fixture({
    "collection.yaml": guideConfig,
    "intro.md":
      "---\nid: intro\nslug: intro\ntitle: Introduction\n---\n# Introduction\n\n[Markdown](./target.md)\n[MDX](./target.mdx)\n",
    "target.md": "---\nid: target-markdown\nslug: markdown\ntitle: Markdown\n---\n# Markdown\n",
    "target.mdx": "---\nid: target-mdx\nslug: mdx\ntitle: MDX\n---\n# MDX\n",
  });
  const result = await compileGuides({ dir });
  expect(result.references.map(({ reference }) => reference.name)).toEqual([
    "target-markdown",
    "target-mdx",
  ]);
  await rm(join(dir, "target.mdx"));
  await expect(compileGuides({ dir })).rejects.toMatchObject({
    diagnostics: [expect.objectContaining({ id: "link-page-not-found" })],
  });
});

test("Wiki fallback cannot rebind an absent Markdown extension or an escaping source path", async () => {
  const dir = await fixture({
    "wiki.yaml": "id: docs\ntitle: Docs\nnavigation: [start]\n",
    "start.md": "# Start\n\n[Wrong extension](./start.mdx)\n[Outside root](../../start)\n",
  });
  await expect(compileWiki({ dir })).rejects.toMatchObject({
    diagnostics: [
      expect.objectContaining({ id: "link-page-not-found" }),
      expect.objectContaining({ id: "link-page-not-found" }),
    ],
  });
});

test("a non-Markdown download and app route do not resolve to a similarly named Guide source", async () => {
  const dir = await fixture({
    "collection.yaml": guideConfig,
    "intro.md":
      "---\nid: intro\nslug: intro\ntitle: Introduction\n---\n# Introduction\n\n[Download](./api.json)\n[Application](/api.json)\n[Guide](./api.json.md)\n",
    "api.json.md":
      "---\nid: api-guide\nslug: api-reference\ntitle: API Reference\n---\n# API Reference\n",
    "api.json": "{}\n",
  });
  const result = await compileGuides({
    dir,
    assets: {
      generateName: createProjectAssetNameGenerator({
        projectRoot: dir,
        projectNamespace: "example/non-markdown",
      }),
    },
  });
  const introduction = result.resources.find((resource) => resource.name === "intro");
  if (introduction?.type !== "Guide") throw new Error("Expected introduction Guide");
  expect(introduction.spec.content.value).toContain("[Download](asset:auto-v1-");
  expect(introduction.spec.content.value).toContain("[Application](/api.json)");
  expect(introduction.spec.content.value).toContain("[Guide](ref://guide/api-guide)");
  expect(result.references).toMatchObject([
    { href: "./api.json.md", reference: { type: "Guide", name: "api-guide" } },
  ]);
  expect(result.resources.filter((resource) => resource.type === "Asset")).toHaveLength(1);
  expect(result.payloads).toHaveLength(1);
});

test("a Guide checks relative targets and leaves root-relative application URLs alone", async () => {
  const blocks = (hrefs: string[]) =>
    hrefs.flatMap((href) => [`[Target](${href})`, `{% card title="Target" href="${href}" /%}`]);
  const compileIntro = async (hrefs: string[]) =>
    compileGuides({
      dir: await fixture({
        "collection.yaml": guideConfig,
        "intro.md": `# Introduction\n\n${blocks(hrefs).join("\n\n")}\n`,
        // A missing `./api.json` is not this page.
        "api.json.md": "---\nid: api-guide\nslug: api-reference\n---\n# API Reference\n",
      }),
      validation: { links: "warning" },
    });

  const missing = ["./missing", "missing", "./missing/", "./missing.md", "./api.json"];
  const refused = await compileIntro(missing);
  expect(refused.diagnostics.map(({ id }) => id)).toEqual(
    blocks(missing).map(() => "link-page-not-found"),
  );
  expect(refused.references).toEqual([]);

  const application = ["/account", "/account/settings/", "/api.json", "/search?q=topik"];
  const accepted = await compileIntro(application);
  expect(accepted.diagnostics).toEqual([]);
  expect(accepted.references).toEqual([]);
});

test("a Wiki file download does not fall back to a dotted source alias", async () => {
  const dir = await fixture({
    "wiki.yaml":
      "id: docs\ntitle: Docs\nnavigation:\n  - start\n  - type: page\n    slug: api-reference\n    source: api.json\n",
    "start.md": "# Start\n\n[Download](./api.json)\n",
    "api.json.md": "# API reference\n",
    "api.json": "{}\n",
  });
  const result = await compileWiki({
    dir,
    assets: {
      generateName: createProjectAssetNameGenerator({
        projectRoot: dir,
        projectNamespace: "example/non-markdown",
      }),
    },
  });
  expect(result.references).toEqual([]);
  expect(result.resources.filter((resource) => resource.type === "Asset")).toHaveLength(1);
});

test.each(["wiki", "guide"] as const)(
  "%s keeps an extensionless download distinct from a declared Markdown source",
  async (kind) => {
    const dir = await fixture({
      ...(kind === "wiki"
        ? {
            "wiki.yaml": "id: docs\ntitle: Docs\nnavigation: [home, manual]\n",
          }
        : { "collection.yaml": guideConfig }),
      "home.md": "---\nid: home\n---\n# Home\n\n[Download](./manual)\n[Page](./manual.md)\n",
      "manual.md": "---\nid: manual-page\n---\n# Manual\n",
      manual: "Download these exact bytes.\n",
    });
    const compile = kind === "wiki" ? compileWiki : compileGuides;
    const options = {
      dir,
      assets: {
        generateName: createProjectAssetNameGenerator({
          projectRoot: dir,
          projectNamespace: "example/extensionless-download",
        }),
      },
    };
    const result = await compile(options);
    const home = result.resources.find((resource) => resource.name === "home");
    if (home?.type !== "WikiPage" && home?.type !== "Guide") throw new Error("Expected home");
    expect(home.spec.content.value).toContain("[Download](asset:auto-v1-");
    expect(home.spec.content.value).toContain(
      `[Page](ref://${kind === "wiki" ? "wiki-page" : "guide"}/manual-page)`,
    );
    expect(result.references).toMatchObject([{ href: "./manual.md", status: "verified" }]);
    expect(result.resources.filter((resource) => resource.type === "Asset")).toHaveLength(1);
    expect(result.payloads).toHaveLength(1);
    expect(new TextDecoder().decode(result.payloads[0].bytes)).toBe(
      "Download these exact bytes.\n",
    );

    // An absent download still permits the existing extensionless document alias.
    await rm(join(dir, "manual"));
    const withoutDownload = await compile(options);
    expect(withoutDownload.references.map((reference) => reference.href)).toEqual([
      "./manual",
      "./manual.md",
    ]);
    expect(withoutDownload.payloads).toEqual([]);

    // A same-stem page must not mask an unsupported file at the download path.
    const outside = await fixture({ secret: "Outside bytes must not be published.\n" });
    await symlink(join(outside, "secret"), join(dir, "manual"));
    await expect(compile(options)).rejects.toMatchObject({
      name: "AssetCompilationError",
      diagnostics: [expect.objectContaining({ id: "TOPIK_ASSET_FILE_TYPE_UNSUPPORTED" })],
    });
  },
);

test("Wiki resolves the root route without admitting escaping paths", async () => {
  const dir = await fixture({
    "wiki.yaml": "id: docs\ntitle: Docs\nnavigation: [index, intro]\n",
    "index.md": "---\nid: home-page\n---\n# Home\n",
    "intro.md":
      '# Intro\n\n[Home](/)\n[Heading][home]\n\n[home]: /?view=a%20b&view=c#home\n\n{% card title="Home" href="/#home" /%}\n',
  });
  const result = await compileWiki({ dir });
  const home = result.resources.find(
    (resource) => resource.type === "WikiPage" && resource.spec.title === "Home",
  )!;
  expect(result.diagnostics).toEqual([]);
  expect(result.references).toMatchObject([
    { href: "/", reference: { name: home.name, search: "", hash: "" }, status: "verified" },
    {
      href: "/?view=a%20b&view=c#home",
      reference: { name: home.name, search: "?view=a%20b&view=c", hash: "home" },
      status: "verified",
    },
    {
      href: "/#home",
      kind: "card",
      reference: { name: home.name, hash: "home" },
      status: "verified",
    },
  ]);
  const intro = result.resources.find(
    (resource) => resource.type === "WikiPage" && resource.spec.title === "Intro",
  );
  if (intro?.type !== "WikiPage") throw new Error("Expected intro");
  expect(intro.spec.content.value).toContain(`[Home](ref://wiki-page/${home.name})`);

  await writeFile(join(dir, "intro.md"), "# Intro\n\n[Missing](/#missing)\n");
  await expect(compileWiki({ dir })).rejects.toMatchObject({
    diagnostics: [expect.objectContaining({ id: "link-fragment-not-found" })],
  });

  await writeFile(
    join(dir, "intro.md"),
    "# Intro\n\n[Escape](../../)\n[Encoded](%2E%2E/%2E%2E/)\n[Absolute](/../)\n",
  );
  await expect(compileWiki({ dir })).rejects.toMatchObject({
    diagnostics: [
      expect.objectContaining({ id: "link-page-not-found" }),
      expect.objectContaining({ id: "link-page-not-found" }),
      expect.objectContaining({ id: "link-page-not-found" }),
    ],
  });
});

const sharedHrefCases = (["wiki", "guide"] as const).flatMap((kind) =>
  (["link-first", "card-first"] as const).flatMap((order) =>
    (["inline", "reference"] as const).flatMap((style) =>
      (["regular", "symlink", "hardlink", "executable"] as const).map((fileType) => ({
        kind,
        order,
        style,
        fileType,
      })),
    ),
  ),
);

test.each(sharedHrefCases)(
  "$kind keeps $style downloads and cards independent: $order, $fileType file",
  async ({ kind, order, style, fileType }) => {
    const download =
      style === "inline" ? "[Download](./manual)" : "[Download][download]\n\n[download]: ./manual";
    const card = '{% card title="Manual page" href="./manual" /%}';
    const content = (order === "link-first" ? [download, card] : [card, download]).join("\n\n");
    const source = (body: string) => `---\nid: home\n---\n# Home\n\n${body}\n`;
    const dir = await fixture({
      ...(kind === "wiki"
        ? {
            "wiki.yaml": "id: docs\ntitle: Docs\nnavigation: [home, manual]\n",
          }
        : { "collection.yaml": guideConfig }),
      "home.md": source(download),
      "manual.md": "---\nid: manual-page\n---\n# Manual\n",
    });
    const bytes = "Download these exact bytes.\n";
    if (fileType === "symlink" || fileType === "hardlink") {
      const outside = await fixture({ secret: "Outside bytes must not be published.\n" });
      await (fileType === "symlink" ? symlink : link)(join(outside, "secret"), join(dir, "manual"));
    } else {
      await writeFile(join(dir, "manual"), bytes);
      if (fileType === "executable") await chmod(join(dir, "manual"), 0o755);
    }
    const compile = kind === "wiki" ? compileWiki : compileGuides;
    const options = {
      dir,
      assets: {
        generateName: createProjectAssetNameGenerator({
          projectRoot: dir,
          projectNamespace: "example/shared-link-card-href",
        }),
      },
    };
    const unsupported = {
      name: "AssetCompilationError",
      diagnostics: [expect.objectContaining({ id: "TOPIK_ASSET_FILE_TYPE_UNSUPPORTED" })],
    };
    // Adding a card with the same href must not alter the download's admission or identity.
    if (fileType !== "regular") {
      await expect(compile(options)).rejects.toMatchObject(unsupported);
      await writeFile(join(dir, "home.md"), source(content));
      await expect(compile(options)).rejects.toMatchObject(unsupported);
      return;
    }
    const withoutCard = await compile(options);
    expect(withoutCard.payloads).toHaveLength(1);
    await writeFile(join(dir, "home.md"), source(content));
    const result = await compile(options);
    expect(result.payloads).toEqual(withoutCard.payloads);
    expect(new TextDecoder().decode(result.payloads[0].bytes)).toBe(bytes);
    const asset = result.resources.find((resource) => resource.type === "Asset")!;
    const home = result.resources.find((resource) => resource.name === "home");
    if (home?.type !== "WikiPage" && home?.type !== "Guide") throw new Error("Expected home");
    const links = analyzeTopikContent(home.spec.content.value).links;
    expect(links.find((reference) => reference.kind === "link")?.href).toBe(`asset:${asset.name}`);
    expect(links.find((reference) => reference.kind === "card")?.href).toBe(
      `ref://${kind === "wiki" ? "wiki-page" : "guide"}/manual-page`,
    );
    expect(result.references).toMatchObject([
      { kind: "card", href: "./manual", reference: { name: "manual-page" }, status: "verified" },
    ]);

    await rm(join(dir, "manual"));
    const withoutDownload = await compile(options);
    expect(withoutDownload.payloads).toEqual([]);
    expect(withoutDownload.references).toHaveLength(2);
    expect(withoutDownload.references.map((reference) => reference.reference.name)).toEqual([
      "manual-page",
      "manual-page",
    ]);
  },
);
