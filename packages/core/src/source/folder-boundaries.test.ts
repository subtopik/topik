import { posix } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import type { Resource } from "../resource";
import type { WikiNavNode } from "@topik/schema/wiki/v1";
import { resolveCourseContentHref, resolveCourseNavigation } from "../course-navigation";
import { resolveWikiContentHref, resolveWikiNavigation } from "../wiki-navigation";
import { readSourceProject, withSourceScratch, type SourceProject } from "./project";
import { compileManifest } from "../compile/manifest";
import { planSourceUpdates, type SourceResourceOperation } from "./plan";
import { decodeSource, encodeSource } from "./syntax";

type Kind = "wiki" | "course" | "collection";
type Page = Extract<Resource, { type: "WikiPage" | "CoursePage" | "Guide" }>;
type Declaration = { path: string; name: string; slug?: string; body?: string };
const cohort = "a".repeat(64);

test("public navigation routes retain their own slug grammar", () => {
  const wiki = resolveWikiNavigation([
    { type: "page", page: "home", slug: "con", sourcePath: "home" },
  ]);
  expect(resolveWikiContentHref("/con", "home", wiki)?.page.page).toBe("home");
  const course = resolveCourseNavigation({
    course: "docs",
    modules: [{ name: "basics", slug: "basics" }],
    pages: [{ name: "home", module: "basics", slug: "con", sourcePath: "home" }],
  });
  expect(resolveCourseContentHref("/basics/con", "home", course)?.page.page).toBe("home");
});

const emptyAuthority = { resources: [], exclusive: [], shared: [], create: [] };
const file = (path: string, text: string) => ({
  path,
  mode: "100644" as const,
  bytes: encodeSource(text),
});
const getPage = (resources: readonly Resource[], name = "home") =>
  resources.find(
    (resource): resource is Page =>
      ["WikiPage", "CoursePage", "Guide"].includes(resource.type) && resource.name === name,
  )!;
function tree(kind: Kind, pages: Declaration[], guides: Declaration[] = []) {
  const config = {
    id: "docs",
    title: "Docs",
    ...(kind === "wiki"
      ? {
          navigation: pages.map(({ path, name, slug }) => ({
            type: "page",
            source: path.replace(/\.mdx?$/, ""),
            slug: slug ?? name,
          })),
        }
      : kind === "course"
        ? {
            slug: "docs",
            modules: [
              {
                id: "basics",
                title: "Basics",
                slug: "basics",
                pages: pages.map(({ path }) => path.replace(/\.mdx?$/, "")),
              },
            ],
          }
        : {}),
  };
  const collections = [
    ...new Set(
      (kind === "collection" ? [...pages, ...guides] : guides).map(({ path }) =>
        posix.dirname(path),
      ),
    ),
  ];
  const sources: { kind: Kind; config: string }[] =
    kind === "collection" ? [] : [{ kind, config: "config.yaml" }];
  const configurations = kind === "collection" ? [] : [file("config.yaml", JSON.stringify(config))];
  for (const [index, directory] of collections.entries()) {
    const path = posix.join(directory, "collection.yaml");
    sources.push({ kind: "collection", config: path });
    configurations.push(file(path, JSON.stringify({ id: `collection-${index}`, title: "Guides" })));
  }
  return [
    file(".topik.yaml", JSON.stringify({ version: 1, namespace: "folders", sources })),
    ...configurations,
    ...[...pages, ...guides].map(({ path, name, slug, body }) =>
      file(
        path,
        `---\nid: ${name}\ntitle: ${name}\nslug: ${slug ?? name}\n---\n${body ?? "# Landing\n"}`,
      ),
    ),
  ];
}
const contexts = (project: SourceProject, kind: Kind, key: string) =>
  kind === "wiki"
    ? { referenceContexts: { [key]: project.wikiContexts["Wiki/docs"] } }
    : kind === "course"
      ? { courseReferenceContexts: { [key]: project.courseContexts["Course/docs"] } }
      : {};
const authority = (project: SourceProject) => ({
  resources: project.compilation.resources.map(({ type, name }) => `${type}/${name}`),
  exclusive: project.documents
    .filter(({ path, config }) => path !== config)
    .map(({ path, mode, sha256 }) => ({ path, mode, sha256 })),
  shared: project.configurations.filter(({ path }) => path !== ".topik.yaml"),
  create: [],
});
function resolve(project: SourceProject, kind: "wiki" | "course", href: string) {
  if (kind === "course")
    return resolveCourseContentHref(
      href,
      "home",
      resolveCourseNavigation(project.courseContexts["Course/docs"]),
    );
  const wiki = project.wikiContexts["Wiki/docs"];
  return resolveWikiContentHref(href, "home", resolveWikiNavigation(wiki.spec.navigation ?? []));
}
async function noop(project: SourceProject, kind: Kind, body?: string, authoringUpdate = false) {
  const desired = structuredClone(project.compilation.resources);
  const home = getPage(desired);
  if (body !== undefined) home.spec.content.value = body;
  const result = await planSourceUpdates({
    project,
    packageCohort: cohort,
    expectedTreeDigest: project.treeDigest,
    desiredResources: desired,
    operations: authoringUpdate ? [{ kind: "update", resource: `${home.type}/home` }] : [],
    authority: authoringUpdate ? authority(project) : emptyAuthority,
    ...contexts(project, kind, `${home.type}/home`),
  });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  expect(result.ok && result.plan.changes).toEqual([]);
}

test.each(
  (["wiki", "course"] as const).flatMap((kind) =>
    [false, true].map((authored) => ({ kind, authored })),
  ),
)(
  "$kind preserves cross-source folder identity when a new route shadows it (authored=$authored)",
  async ({ kind, authored }) => {
    const route = kind === "wiki" ? "/files" : "/basics/files";
    const body = `# Home\n\n[Landing](${route}?q=%E9#landing)\n\n[Again](${route}?q=%E9#landing)\n`;
    const project = await readSourceProject({
      tree: tree(
        kind,
        [
          { path: "home.md", name: "home", body },
          { path: "other.md", name: "other" },
        ],
        [{ path: `${route.slice(1)}/index.md`, name: "landing" }],
      ),
    });
    const desired = structuredClone(project.compilation.resources);
    const home = getPage(desired);
    expect(home.spec.content.value).toContain("ref://guide/landing?q=%E9#landing");
    if (authored) home.spec.content.value = body;
    const other = getPage(desired, "other");
    const operations: SourceResourceOperation[] = authored
      ? [{ kind: "update", resource: `${home.type}/home` }]
      : [];
    if (other.type === "CoursePage") {
      other.spec.slug = "files";
      operations.push({ kind: "update", resource: "CoursePage/other" });
    } else {
      const wiki = desired.find((resource) => resource.type === "Wiki")!;
      const node = (wiki.spec.navigation as WikiNavNode[]).find(
        (node) => node.type === "page" && node.page === "other",
      )!;
      if (node.type === "page") node.slug = "files";
      operations.push({ kind: "update", resource: "Wiki/docs" });
    }
    const request = {
      project,
      packageCohort: cohort,
      expectedTreeDigest: project.treeDigest,
      desiredResources: desired,
      operations,
      authority: authority(project),
      ...contexts(project, kind, `${home.type}/home`),
    };
    const result = await planSourceUpdates(request);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(getPage(result.plan.candidate.compilation.resources).spec.content).toEqual(
      getPage(project.compilation.resources).spec.content,
    );
    expect(result.plan.derivedRepairs.filter(({ kind }) => kind === "reference")).toHaveLength(2);
    expect(
      decodeSource(result.plan.candidate.tree.find(({ path }) => path === "home.md")!.bytes),
    ).toContain(`[Landing](${route.slice(1)}/index.md?q=%E9#landing)`);
    for (const scope of ["resource", "file"] as const) {
      const admitted = authority(project);
      if (scope === "resource")
        admitted.resources = admitted.resources.filter((key) => key !== `${home.type}/home`);
      else admitted.exclusive = admitted.exclusive.filter(({ path }) => path !== "home.md");
      const denied = await planSourceUpdates({ ...request, authority: admitted });
      expect(denied).toMatchObject({
        ok: false,
        diagnostics: [
          expect.objectContaining({
            code: scope === "resource" ? "resource-scope-denied" : "exclusive-authority-required",
          }),
        ],
      });
    }
    await noop(result.plan.candidate, kind);
    await noop(
      result.plan.candidate,
      kind,
      getPage(result.plan.candidate.compilation.resources).spec.content.value.replaceAll(
        "ref://guide/landing?q=%E9#landing",
        `${route.slice(1)}/index.md?q=%E9#landing`,
      ),
      true,
    );
  },
);

test.each(["", "section/"].flatMap((prefix) => [false, true].map((exact) => ({ prefix, exact }))))(
  "Wiki exact index routes agree across compilation, reader and portable writes ($prefix, $exact)",
  async ({ prefix, exact }) => {
    const href = `/${prefix}index?q=%E9#landing`;
    const body = `# Landing\n\n[Special](${href})\n`;
    const entries = tree("wiki", [
      { path: "home.md", name: "home", slug: prefix ? "section" : "index", body },
      ...(exact ? [{ path: "special.md", name: "special", slug: `${prefix}index/index` }] : []),
    ]);
    const project = await readSourceProject({ tree: entries });
    const target = exact ? "special" : "home";
    expect(getPage(project.compilation.resources).spec.content.value).toContain(
      `ref://wiki-page/${target}?q=%E9#landing`,
    );
    expect(resolve(project, "wiki", href)).toMatchObject({
      page: { page: target },
      route: exact ? `${prefix}index` : prefix.replace(/\/$/, ""),
      search: "?q=%E9",
      hash: "landing",
    });
    expect(resolve(project, "wiki", `/${prefix}%69ndex`)?.page.page).toBe(target);
    expect(resolve(project, "wiki", "/home.md")?.page.page).toBe("home");
    expect(resolve(project, "wiki", `/${prefix}index/`)).toBeNull();
    await noop(project, "wiki");
    await noop(project, "wiki", body);
  },
);

test.each(["", "section/"])(
  "Wiki %sindex route aliases agree with compilation and no-op writes",
  async (prefix) => {
    const href = `/${prefix}index?q=%E9#landing`;
    const body = `# Home\n\n[Root](${href})\n`;
    const project = await readSourceProject({
      tree: tree("wiki", [
        { path: "home.md", name: "home", body },
        { path: "root.md", name: "root", slug: prefix ? "section" : "index" },
        { path: `${prefix}index/README.md`, name: "landing" },
      ]),
    });
    expect(getPage(project.compilation.resources).spec.content.value).toContain(
      "ref://wiki-page/root?q=%E9#landing",
    );
    expect(resolve(project, "wiki", href)?.page.page).toBe("root");
    await noop(project, "wiki");
    await noop(project, "wiki", body);
  },
);

test.each(
  (["wiki", "course"] as const).flatMap((kind) =>
    [
      "./files//nested/",
      "./files/%2Fnested/",
      "./files/./nested/",
      "./files/unused/../nested/",
    ].map((path) => ({ kind, path })),
  ),
)("$kind normalizes $path consistently across APIs", async ({ kind, path }) => {
  const href = `${path}?q=%E9#landing`;
  const body = `# Home\n\n[Landing](${href})\n`;
  const project = await readSourceProject({
    tree: tree(kind, [
      { path: "home.md", name: "home", body },
      { path: "files/nested/index.md", name: "landing" },
    ]),
  });
  expect(getPage(project.compilation.resources).spec.content.value).toContain(
    `ref://${kind}-page/landing?q=%E9#landing`,
  );
  expect(resolve(project, kind, href)).toMatchObject({
    page: { page: "landing" },
    search: "?q=%E9",
    hash: "landing",
  });
  expect(resolve(project, kind, "../files/nested/")).toBeNull();
  await noop(project, kind);
  await noop(project, kind, body);
});

test.each(["wiki", "course", "collection"] as const)(
  "%s contained parent-folder paths can select the project-root landing",
  async (kind) => {
    const pages = [
      { path: "nested/home.md", name: "home", body: "# Home\n\n[Landing](../?q=%E9#landing)\n" },
      { path: "index.md", name: "landing" },
    ];
    const control = await readSourceProject({
      tree: tree(kind, [
        { ...pages[0], body: pages[0].body!.replace("../?", "../index.md?") },
        pages[1],
      ]),
    });
    const project = await readSourceProject({ tree: tree(kind, pages) });
    expect(getPage(project.compilation.resources).spec.content).toEqual(
      getPage(control.compilation.resources).spec.content,
    );
    if (kind !== "collection")
      expect(resolve(project, kind, "../?q=%E9#landing")?.page.page).toBe("landing");
    await noop(project, kind);
  },
);

test.each(
  (["wiki", "course", "collection"] as const).flatMap((kind) =>
    (["error", "warning", "off"] as const).flatMap((links) =>
      [false, true].map((card) => ({ kind, links, card })),
    ),
  ),
)(
  "$kind rejects out-of-root folder references (card=$card, links=$links)",
  async ({ kind, links, card }) => {
    const href = "../../target/files/";
    const body = card ? `{% card href="${href}" title="Landing" /%}\n` : `[Landing](${href})\n`;
    await withSourceScratch(
      tree(kind, [{ path: "nested/home.md", name: "home", body }]),
      async (dir) => {
        const compilation = compileManifest({ dir, validation: { links } });
        if (links === "error")
          await expect(compilation).rejects.toMatchObject({
            diagnostics: [expect.objectContaining({ id: "link-page-not-found" })],
          });
        else {
          const result = await compilation;
          expect(result.references).toEqual([]);
          expect(result.diagnostics).toEqual(
            links === "off"
              ? []
              : [expect.objectContaining({ id: "link-page-not-found", level: "warning" })],
          );
        }
      },
    );
  },
);

test.each(
  [
    ...(["wiki", "course"] as const).flatMap((kind) =>
      ["con", "aux", "normal"].map((slug) => ({ kind, slug, moduleSlug: "basics" })),
    ),
    ...["con", "aux"].map((moduleSlug) => ({
      kind: "course" as const,
      slug: "normal",
      moduleSlug,
    })),
  ].flatMap((entry) => ["", "docs"].map((directory) => ({ ...entry, directory }))),
)(
  "$kind public route $moduleSlug/$slug is independent of filenames ($directory)",
  async ({ kind, slug, moduleSlug, directory }) => {
    const route = kind === "course" ? `/${moduleSlug}/${slug}` : `/${slug}`;
    const href = `${route}?q=%E9&discount=25%#landing`;
    const body = `# Home\n\n[Lesson](${href})\n\n{% card title="Lesson" href="${href}" /%}\n`;
    const files = tree(kind, [
      { path: "home.md", name: "home", body },
      { path: "lesson.md", name: "lesson", slug },
    ]);
    if (kind === "course") {
      const config = files.find(({ path }) => path === "config.yaml")!;
      const value = JSON.parse(decodeSource(config.bytes));
      value.modules[0].slug = moduleSlug;
      config.bytes = encodeSource(JSON.stringify(value));
    }
    for (const entry of files) {
      if (entry.path === ".topik.yaml") {
        const manifest = JSON.parse(decodeSource(entry.bytes));
        for (const source of manifest.sources) source.config = posix.join(directory, source.config);
        entry.bytes = encodeSource(JSON.stringify(manifest));
      } else entry.path = posix.join(directory, entry.path);
    }
    const project = await readSourceProject({ tree: files });
    expect(project.compilation.references).toHaveLength(2);
    expect(
      project.compilation.references.every(
        ({ reference }) =>
          reference.name === "lesson" &&
          reference.search === "?q=%E9&discount=25%" &&
          reference.hash === "landing",
      ),
    ).toBe(true);
    expect(resolve(project, kind, href)?.page.page).toBe("lesson");
    await noop(project, kind);
    await noop(project, kind, body);
    const desired = structuredClone(project.compilation.resources);
    const home = getPage(desired);
    home.spec.content.value = `${body}\nEdited paragraph.\n`;
    const result = await planSourceUpdates({
      project,
      expectedTreeDigest: project.treeDigest,
      packageCohort: cohort,
      desiredResources: desired,
      operations: [{ kind: "update", resource: `${home.type}/home` }],
      authority: authority(project),
      ...contexts(project, kind, `${home.type}/home`),
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (result.ok) {
      const written = decodeSource(
        result.plan.candidate.tree.find(({ path }) => path === posix.join(directory, "home.md"))!
          .bytes,
      );
      expect(written).toContain(href);
      expect(written).toContain("Edited paragraph.");
      await noop(result.plan.candidate, kind);
    }
    // The same spelling with a slash requests a physical folder, not the public route.
    const invalid = files.map((entry) =>
      entry.path === posix.join(directory, "home.md")
        ? { ...entry, bytes: encodeSource(decodeSource(entry.bytes).replaceAll(href, `${route}/`)) }
        : entry,
    );
    await withSourceScratch(invalid, async (dir) => {
      await expect(compileManifest({ dir })).rejects.toMatchObject({
        diagnostics: [
          expect.objectContaining({ id: "link-page-not-found" }),
          expect.objectContaining({ id: "link-page-not-found" }),
        ],
      });
    });
  },
);

test.each(
  (["wiki", "course", "collection"] as const).flatMap((kind) =>
    ["./missing%/", "./missing%E9/", "./missing%E9%2F", "./missing%.md/"].flatMap((href) =>
      (["error", "warning", "off"] as const).flatMap((links) =>
        [false, true].map((card) => ({ kind, href, links, card })),
      ),
    ),
  ),
)(
  "$kind malformed folder $href follows links=$links (card=$card)",
  async ({ kind, href, links, card }) => {
    const body = card ? `{% card title="Folder" href="${href}" /%}\n` : `[Folder](${href})\n`;
    await withSourceScratch(tree(kind, [{ path: "home.md", name: "home", body }]), async (dir) => {
      const result = compileManifest({ dir, validation: { links } });
      if (links === "error")
        await expect(result).rejects.toMatchObject({
          diagnostics: [expect.objectContaining({ id: "link-page-not-found" })],
        });
      else {
        const compiled = await result;
        expect(compiled.references).toEqual([]);
        expect(compiled.diagnostics).toEqual(
          links === "off"
            ? []
            : [expect.objectContaining({ id: "link-page-not-found", level: "warning" })],
        );
      }
    });
  },
);

test.each(
  (["wiki", "course", "collection"] as const).flatMap((kind) =>
    ["?q=%E9", "?discount=25%"].map((query) => ({ kind, query })),
  ),
)("$kind folder queries remain opaque: $query", async ({ kind, query }) => {
  const href = `./files/${query}#landing`;
  const body = `[Folder](${href})\n\n{% card title="Folder" href="${href}" /%}\n`;
  const project = await readSourceProject({
    tree: tree(kind, [
      { path: "home.md", name: "home", body },
      { path: "files/index.md", name: "landing" },
    ]),
  });
  expect(project.compilation.references).toHaveLength(2);
  expect(
    project.compilation.references.every(
      ({ reference }) =>
        reference.name === "landing" && reference.search === query && reference.hash === "landing",
    ),
  ).toBe(true);
  await noop(project, kind);
});

test.each(["wiki", "course"] as const)(
  "a saved %s link keeps its page when the moved document has a new neighbour",
  async (kind) => {
    const doc = (name: string, body: string) =>
      `---\nid: ${name}\nslug: ${name}\ntitle: ${name}\n---\n${body}\n`;
    const project = await readSourceProject({
      tree: [
        file(
          ".topik.yaml",
          `version: 1\nnamespace: test\nsources: [{kind: ${kind}, config: main.yaml}, {kind: collection, config: sub/collection.yaml}]\n`,
        ),
        file(
          "main.yaml",
          kind === "wiki"
            ? "id: main\ntitle: Main\nnavigation: [home, b]\n"
            : "id: main\ntitle: Main\nslug: main\nmodules: [{id: m, title: M, slug: m, pages: [home, b]}]\n",
        ),
        file("sub/collection.yaml", "id: sub\ntitle: Guides\ninclude: [b.md]\n"),
        file("home.md", doc("home", "[Read](b.md)")),
        file("b.md", doc("b", "Target")),
        file("sub/b.md", doc("other", "Unrelated")),
      ],
    });
    const key = kind === "wiki" ? "WikiPage/home" : "CoursePage/home";
    const saved =
      kind === "wiki"
        ? { referenceContexts: { [key]: project.wikiContexts["Wiki/main"] } }
        : { courseReferenceContexts: { [key]: project.courseContexts["Course/main"] } };
    const target = `ref://${kind}-page/b`;
    const update = async (
      from: SourceProject,
      desiredResources: readonly Resource[],
      operation: SourceResourceOperation,
      retained = {},
    ) => {
      const result = await planSourceUpdates({
        project: from,
        packageCohort: cohort,
        expectedTreeDigest: from.treeDigest,
        desiredResources: [...desiredResources],
        operations: [operation],
        authority: { ...authority(from), create: ["sub/home.md"] },
        ...retained,
      });
      if (!result.ok) throw new Error(JSON.stringify(result));
      return readSourceProject({ tree: result.plan.candidate.tree });
    };
    const moved = await update(project, project.compilation.resources, {
      kind: "move",
      resource: key,
      path: "sub/home.md",
    });
    const desired = structuredClone(moved.compilation.resources);
    getPage(desired).spec.content.value = "Edited [Read](b.md)\n";
    const edited = await update(moved, desired, { kind: "update", resource: key }, saved);
    expect(getPage(edited.compilation.resources).spec.content.value).toBe(
      `Edited [Read](${target})\n`,
    );
  },
);

test.each(["wiki", "course"] as const)(
  "a saved %s root folder link keeps its spelling after a move",
  async (kind) => {
    const project = await readSourceProject({
      tree: tree(
        kind,
        [
          { path: "home.md", name: "home" },
          { path: "other.md", name: "other" },
        ],
        [{ path: "files/index.md", name: "landing" }],
      ),
    });
    const key = `${kind === "wiki" ? "WikiPage" : "CoursePage"}/home`;
    let current = project;
    for (const body of [undefined, "[Read](/files/)\n"]) {
      const desired = structuredClone(current.compilation.resources);
      if (body) getPage(desired).spec.content.value = body;
      const result = await planSourceUpdates({
        project: current,
        packageCohort: cohort,
        expectedTreeDigest: current.treeDigest,
        desiredResources: desired,
        operations: [
          body
            ? { kind: "update", resource: key }
            : { kind: "move", resource: key, path: "sub/home.md" },
        ],
        authority: { ...authority(current), create: body ? [] : ["sub/home.md"] },
        ...(body ? contexts(project, kind, key) : {}),
      });
      if (!result.ok) throw new Error(JSON.stringify(result));
      current = await readSourceProject({ tree: result.plan.candidate.tree });
    }
    const source = current.tree.find(({ path }) => path === "sub/home.md")!;
    expect(decodeSource(source.bytes)).toContain("[Read](/files/)");
    expect(getPage(current.compilation.resources).spec.content.value).toBe(
      "[Read](ref://guide/landing)\n",
    );
  },
);

/** `home.md` moves, then its body is saved again with the navigation from before the move. */
async function saveAfterMove(
  kind: "wiki" | "course",
  options: {
    path: string;
    body: string;
    pages?: Declaration[];
    guides?: Declaration[];
    added?: ReturnType<typeof file>[];
    from?: string;
    /** Changes the files of the moved project. */
    change?: (tree: ReturnType<typeof file>[]) => ReturnType<typeof file>[];
  },
) {
  const project = await readSourceProject({
    tree: tree(
      kind,
      [
        { path: options.from ?? "home.md", name: "home", body: `${options.body}\n` },
        ...(options.pages ?? []),
      ],
      options.guides,
    ),
  });
  const key = `${kind === "wiki" ? "WikiPage" : "CoursePage"}/home`;
  const move = await planSourceUpdates({
    project,
    packageCohort: cohort,
    expectedTreeDigest: project.treeDigest,
    desiredResources: project.compilation.resources,
    operations: [{ kind: "move", resource: key, path: options.path }],
    authority: { ...authority(project), create: [options.path] },
  });
  if (!move.ok) throw new Error(JSON.stringify(move));
  const files = [
    ...move.plan.candidate.tree.map((entry) =>
      options.added && entry.path === ".topik.yaml"
        ? file(
            entry.path,
            decodeSource(entry.bytes).replace(
              '"sources":[',
              '"sources":[{"kind":"collection","config":"files/collection.yaml"},',
            ),
          )
        : file(entry.path, decodeSource(entry.bytes)),
    ),
    ...(options.added ?? []),
  ];
  const moved = await readSourceProject({ tree: options.change?.(files) ?? files });
  const desired = structuredClone(moved.compilation.resources);
  getPage(desired).spec.content.value = `Edited ${options.body}\n`;
  const result = await planSourceUpdates({
    project: moved,
    packageCohort: cohort,
    expectedTreeDigest: moved.treeDigest,
    desiredResources: desired,
    operations: [{ kind: "update", resource: key }],
    authority: authority(moved),
    ...contexts(project, kind, key),
  });
  if (!result.ok) return result;
  const edited = await readSourceProject({ tree: result.plan.candidate.tree });
  return getPage(edited.compilation.resources).spec.content.value;
}
const files = { path: "files.md", name: "files" };
const landing = { path: "files/index.md", name: "landing" };

describe.each(["wiki", "course"] as const)("a saved %s link to a folder", (kind) => {
  test("keeps its landing page when the document is renamed in its directory", async () => {
    expect(
      await saveAfterMove(kind, {
        path: "new.md",
        body: "[Read](files)",
        pages: [files],
        guides: [landing],
      }),
    ).toBe("Edited [Read](ref://guide/landing)\n");
  });

  test("keeps its landing page when the same Wiki or Course owns it", async () => {
    expect(
      await saveAfterMove(kind, {
        path: "sub/home.md",
        body: "[Read](files/) [Root](/files/)",
        pages: [landing],
      }),
    ).toBe(`Edited [Read](ref://${kind}-page/landing) [Root](ref://${kind}-page/landing)\n`);
  });

  test.each(["../files/", "%2Ffiles/"])(
    "keeps %s, which means the same after a move",
    async (href) => {
      expect(
        await saveAfterMove(kind, {
          from: "from/home.md",
          path: "sub/home.md",
          body: `[Read](${href})`,
          guides: [landing],
        }),
      ).toBe("Edited [Read](ref://guide/landing)\n");
    },
  );

  test("keeps its own landing page when another page has replaced it", async () => {
    expect(
      await saveAfterMove(kind, {
        path: "sub/home.md",
        body: "[Read](files/)",
        pages: [landing, { path: "other.md", name: "other" }],
        // The landing page and the other page exchange their files.
        change: (tree) =>
          tree.map((entry) =>
            entry.path === "files/index.md"
              ? { ...entry, path: "other.md" }
              : entry.path === "other.md"
                ? { ...entry, path: "files/index.md" }
                : entry,
          ),
      }),
    ).toBe(`Edited [Read](ref://${kind}-page/landing)\n`);
  });

  test("is refused when the folder has moved with the document", async () => {
    expect(
      await saveAfterMove(kind, {
        path: "sub/home.md",
        body: "[Read](files)",
        pages: [files],
        guides: [landing],
        change: (tree) =>
          tree.map((entry) =>
            entry.path.startsWith("files/")
              ? { ...entry, path: `sub/${entry.path}` }
              : entry.path === ".topik.yaml"
                ? file(
                    entry.path,
                    decodeSource(entry.bytes).replace("files/coll", "sub/files/coll"),
                  )
                : entry.path === "sub/home.md"
                  ? file(entry.path, decodeSource(entry.bytes).replace("../files/", "files/"))
                  : entry,
          ),
      }),
    ).toMatchObject({ ok: false, diagnostics: [{ code: "reference-unrepresentable" }] });
  });

  test.each([
    ["", ""],
    [" and links to the page", ` [Page](ref://${kind}-page/files)`],
  ])(
    "is refused when its landing page took the page's name beside a document%s",
    async (_name, other) => {
      const result = await saveAfterMove(kind, {
        path: "sub/home.md",
        body: `[Read](files?token=private)${other}`,
        pages: [files],
        guides: [landing],
        change: (tree) =>
          tree
            .map((entry) =>
              entry.path.startsWith("files/")
                ? {
                    ...entry,
                    path: entry.path
                      .replace("files/index", "files/")
                      .replace("files/", "sub/")
                      .replace("sub/.md", "sub/files.md"),
                  }
                : entry.path === ".topik.yaml"
                  ? file(entry.path, decodeSource(entry.bytes).replace("files/coll", "sub/coll"))
                  : entry.path === "sub/home.md"
                    ? file(
                        entry.path,
                        decodeSource(entry.bytes).replace("../files/index.md", "files.md"),
                      )
                    : entry,
            )
            .map((entry) =>
              entry.path === "sub/collection.yaml"
                ? file(entry.path, "id: guides\ntitle: Guides\ninclude: [files.md]\n")
                : entry,
            ),
      });
      expect(result).toMatchObject({
        ok: false,
        diagnostics: [{ code: "reference-unrepresentable" }],
      });
      expect(JSON.stringify(result)).not.toContain("private");
    },
  );

  test("keeps a public route apart from a folder of its name", async () => {
    const route = kind === "wiki" ? "/files" : "/basics/files";
    expect(
      await saveAfterMove(kind, {
        path: "sub/home.md",
        body: `[Route](${route}) [Folder](/files/)`,
        pages: [files],
        guides: [landing],
      }),
    ).toBe(`Edited [Route](ref://${kind}-page/files) [Folder](ref://guide/landing)\n`);
  });

  test.each([
    ["has its landing page elsewhere", { pages: [], guides: [landing] }],
    ["shares its name with a page", { pages: [files], guides: [landing] }],
    [
      "is newer than the page of its name",
      {
        pages: [files],
        added: [
          file("files/collection.yaml", "id: files\ntitle: Files\n"),
          file("files/index.md", "---\nid: landing\nslug: landing\ntitle: L\n---\n# Landing\n"),
        ],
      },
    ],
  ])("is refused after a move to another directory when the folder %s", async (_name, options) => {
    expect(
      await saveAfterMove(kind, { path: "sub/home.md", body: "[Read](files)", ...options }),
    ).toMatchObject({
      ok: false,
      diagnostics: [{ code: "reference-unrepresentable" }],
    });
  });
});
