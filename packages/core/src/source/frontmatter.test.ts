import { compileTopikContent } from "@topik/content";
import { expect, test } from "vite-plus/test";
import type { Guide } from "@topik/schema/guide/v1";
import { readSourceProject, sourceMarkdownSections, type SourceProject } from "./project";
import { planSourceUpdates, type SourceWriteAuthority } from "./plan";
import { parseMarkdownFrontmatter } from "../compile/shared";
import {
  decodeSource,
  encodeSource,
  inspectSourceSyntax,
  patchFrontmatterFields,
  replaySourceByteEdits,
} from "./syntax";

const cohort = "a".repeat(64);
const file = (path: string, raw: string) => ({
  path,
  mode: "100644" as const,
  bytes: encodeSource(raw),
});
const authority = (project: SourceProject): SourceWriteAuthority => ({
  resources: project.documents.map((document) => document.resource),
  exclusive: project.documents.map(({ path, mode, sha256 }) => ({ path, mode, sha256 })),
  shared: [],
  create: [],
});
const projectFor = (raw: string) =>
  readSourceProject({
    tree: [
      file(
        ".topik.yaml",
        "version: 1\nnamespace: test\nsources: [{kind: collection, config: collection.yaml}]\n",
      ),
      file("collection.yaml", "id: docs\ntitle: Docs\n"),
      file("post.md", raw),
    ],
  });

const emptyHeaders = [
  "---\n---\n",
  "---\n\n---\n",
  "---\n# keep Café\n---\n",
  "---\n  # keep Café\n\n# tail\n---\n",
  "---\n# keep\u2028comment\n---\n",
  "---\n# keep\u2029comment\n---\n",
  "---\n# first\r# second\n---\n",
];
test.each(emptyHeaders.flatMap((header) => ["\n", "\r\n", "\r"].map((eol) => ({ header, eol }))))(
  "empty frontmatter supports title insertion and exact no-op: $header with $eol",
  async ({ header, eol }) => {
    const raw = (header + "# Original\n\nExact **body**.\n").replaceAll("\n", eol);
    const project = await projectFor(raw);
    expect(sourceMarkdownSections(encodeSource(raw)).body).toBe(
      "# Original\n\nExact **body**.\n".replaceAll("\n", eol),
    );
    const guide = project.compilation.resources.find(
      (resource): resource is Guide => resource.type === "Guide",
    )!;
    expect(guide.spec.title).toBe("Original");
    const request = {
      project,
      expectedTreeDigest: project.treeDigest,
      packageCohort: cohort,
      desiredResources: project.compilation.resources,
      operations: [],
      authority: authority(project),
    };
    const noOp = await planSourceUpdates(request);
    expect(noOp.ok && noOp.plan.changes).toEqual([]);
    const desired = structuredClone(project.compilation.resources);
    (desired.find((resource) => resource.type === "Guide") as Guide).spec.title = "Edited";
    const result = await planSourceUpdates({
      ...request,
      desiredResources: desired,
      operations: [{ kind: "update", resource: `Guide/${guide.name}` }],
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    const written = result.plan.candidate.tree.find((entry) => entry.path === "post.md")!.bytes;
    const sections = sourceMarkdownSections(written);
    expect(sections.body).toBe(sourceMarkdownSections(encodeSource(raw)).body);
    expect(decodeSource(written)).toContain("title: Edited");
    // The inserted key adds no blank line before the closing fence.
    if (!header.includes("\n\n---")) expect(decodeSource(written)).not.toMatch(/\r?\n\r?\n---/u);
    const priorSections = sourceMarkdownSections(encodeSource(raw));
    expect(sections.frontmatter).toContain(priorSections.frontmatter!);
    expect(project.documents[0].fields).toContainEqual({
      selector: "+",
      insertion: priorSections.frontmatterRange!.end,
    });
    if (eol === "\r\n") expect(decodeSource(written)).not.toMatch(/(?<!\r)\n/u);
    expect(result.plan.candidate.compilation.resources).toEqual(desired);
    expect(
      await planSourceUpdates({
        ...request,
        desiredResources: desired,
        operations: [{ kind: "update", resource: `Guide/${guide.name}` }],
      }),
    ).toEqual(result);
    const repeat = await planSourceUpdates({
      ...request,
      project: result.plan.candidate,
      expectedTreeDigest: result.plan.candidateTreeDigest,
      desiredResources: desired,
      authority: authority(result.plan.candidate),
    });
    expect(repeat.ok && repeat.plan.changes).toEqual([]);
  },
);

test.each(["", "# comment\n", "null\n", "[]\n", "title: first\ntitle: second\n"])(
  "configuration mapping validation stays strict for %s",
  (raw) => {
    expect(() => inspectSourceSyntax(raw)).toThrow();
  },
);

test.each(["\n", "\r\n", "\r"])(
  "empty metadata insertion replays exact UTF-8 ranges with %j",
  (eol) => {
    const raw = `# Café${eol}  # tail`;
    const result = patchFrontmatterFields(raw, { title: "Edited", description: undefined }, eol);
    expect(result.edits).toMatchObject([
      { start: encodeSource(raw).length, end: encodeSource(raw).length },
    ]);
    expect(replaySourceByteEdits(encodeSource(raw), result.edits)).toEqual(result.bytes);
    expect(decodeSource(result.bytes)).toBe(`${raw}${eol}title: Edited${eol}`);
    expect(patchFrontmatterFields(raw, { description: undefined }, eol)).toEqual({
      bytes: encodeSource(raw),
      edits: [],
    });
    expect(() => patchFrontmatterFields("null", { title: "Edited" }, eol)).toThrow();
    expect(() => patchFrontmatterFields(raw, { "labels/new": "value" }, eol)).toThrow();
  },
);

test.each([
  ["title: A\rslug: z", { title: "Edited" }, "\r", 'title: "Edited"\rslug: z'],
  ["title: Café\rslug: z", { slug: undefined }, "\r", "title: Café\r"],
  ["tags:\r- a\r- b\rslug: z", { tags: ["c"] }, "\r", "tags:\r- c\rslug: z"],
  ["labels:\r  a: b\rslug: z", { "labels/c": "d" }, "\r", "labels:\r  a: b\r  c: d\rslug: z"],
  [
    "text: |\r  one\r  two\rslug: z",
    { slug: "y\nx" },
    "\r",
    'text: |\r  one\r  two\rslug: "y\\nx"',
  ],
  ["# comment\rtitle: A", { title: "Edited" }, "\n", '# comment\rtitle: "Edited"'],
  ["# é\rtitle: A\nslug: z", { id: "b" }, "\n", "# é\rtitle: A\nslug: z\nid: b\n"],
  ["a: 1\r\nb: 2\rc: 3", { b: 4, d: 5 }, "\r\n", "a: 1\r\nb: 4\rc: 3\r\nd: 5\r\n"],
])("frontmatter %j with lone CRs keeps its line endings", (raw, updates, eol, expected) => {
  const result = patchFrontmatterFields(raw, updates, eol);
  expect(decodeSource(result.bytes)).toBe(expected);
  expect(replaySourceByteEdits(encodeSource(raw), result.edits)).toEqual(result.bytes);
});

test.each([
  ["\n", ""],
  ["\r\n", ""],
  ["\n", "\uFEFF"],
  ["\r\n", "\uFEFF"],
])("a new body that starts like frontmatter is refused with %j and BOM %j", async (eol, bom) => {
  const project = await projectFor(`${bom}# A\n\nx\n`.replaceAll("\n", eol));
  const update = (value: string) => {
    const desired = structuredClone(project.compilation.resources);
    const guide = desired.find((resource): resource is Guide => resource.type === "Guide")!;
    guide.spec.content.value = value.replaceAll("\n", eol);
    return planSourceUpdates({
      project,
      expectedTreeDigest: project.treeDigest,
      packageCohort: cohort,
      desiredResources: desired,
      operations: [{ kind: "update", resource: `Guide/${guide.name}` }],
      authority: authority(project),
    });
  };
  // A reader of this content takes the block as frontmatter, which no file body can express.
  expect(await update("---\n\nfoo: 1\n\n---\n")).toMatchObject({
    ok: false,
    diagnostics: [{ code: "content-unrepresentable" }],
  });
  // Spelled `***`, as compilation does, the same rules can be written.
  const written = await update("***\n\nfoo: 1\n\n---\n\n# A\n");
  expect(written.ok, JSON.stringify(written)).toBe(true);
});

test.each(
  ["\n", "\r\n", "\r"].flatMap((eol) =>
    ["metadata", "body", "both", "noop"].map((change) => ({ eol, change })),
  ),
)(
  "BOM frontmatter preserves identity, byte ranges and $change edits with $eol",
  async ({ eol, change }) => {
    const header =
      "\uFEFF---\nid: stable-post\ntitle: Original # Café\ncustom: untouched\n---\n".replaceAll(
        "\n",
        eol,
      );
    const body = "# Heading\n\nExact **body**.\n".replaceAll("\n", eol);
    const raw = header + body;
    const project = await projectFor(raw);
    const guide = project.compilation.resources.find(
      (resource): resource is Guide => resource.type === "Guide",
    )!;
    expect(guide.name).toBe("stable-post");
    expect(guide.spec.title).toBe("Original");
    const sections = sourceMarkdownSections(encodeSource(raw));
    expect(sections.frontmatterRange!.start).toBe(3 + 3 + eol.length);
    expect(sections.bodyRange.start).toBe(encodeSource(header).length);
    expect(sections.body).toBe(body);
    const title = project.documents[0].fields.find((field) => field.selector === "title")!;
    expect(decodeSource(encodeSource(raw).slice(title.value!.start, title.value!.end))).toBe(
      "Original",
    );
    const desired = structuredClone(project.compilation.resources);
    const updated = desired.find((resource): resource is Guide => resource.type === "Guide")!;
    if (change === "metadata" || change === "both") updated.spec.title = "Edited";
    if (change === "body" || change === "both") updated.spec.content.value += `${eol}Added.${eol}`;
    const result = await planSourceUpdates({
      project,
      expectedTreeDigest: project.treeDigest,
      packageCohort: cohort,
      desiredResources: desired,
      operations: change === "noop" ? [] : [{ kind: "update", resource: "Guide/stable-post" }],
      authority: authority(project),
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    const written = result.plan.candidate.tree.find((entry) => entry.path === "post.md")!.bytes;
    expect(written.slice(0, 3)).toEqual(encodeSource("\uFEFF"));
    expect(decodeSource(written).match(/---/g)).toHaveLength(2);
    expect(decodeSource(written)).toContain(`# Café${eol}custom: untouched${eol}`);
    if (change === "noop") {
      expect(written).toEqual(encodeSource(raw));
      expect(result.plan.changes).toEqual([]);
    } else if (change === "metadata") {
      expect(sourceMarkdownSections(written).body).toBe(body);
      const patched = patchFrontmatterFields(sections.frontmatter!, { title: "Edited" }, eol);
      const edits = patched.edits.map((edit) => ({
        ...edit,
        start: edit.start + sections.frontmatterRange!.start,
        end: edit.end + sections.frontmatterRange!.start,
      }));
      expect(replaySourceByteEdits(encodeSource(raw), edits)).toEqual(written);
    } else {
      expect(sourceMarkdownSections(written).body).toContain(`Added.${eol}`);
      expect(
        decodeSource(written).startsWith(
          change === "body" ? header : header.replace("title: Original", 'title: "Edited"'),
        ),
      ).toBe(true);
    }
    expect(result.plan.candidate.compilation.resources).toEqual(desired);
  },
);

test.each([
  ["\r", "\n"],
  ["\r", "\r\n"],
  ["\n", "\r\n"],
  ["\r\n", "\n"],
])(
  "metadata edits use the line ending %j of the header, not %j of the body",
  async (eol, bodyEol) => {
    const body = `# A${bodyEol}${bodyEol}Text.${bodyEol}`;
    const project = await projectFor(
      `---\ntitle: A\ndescription: Old\n---\n`.replaceAll("\n", eol) + body,
    );
    const update = async (edit: (spec: Guide["spec"]) => void) => {
      const desired = structuredClone(project.compilation.resources);
      const guide = desired.find((resource): resource is Guide => resource.type === "Guide")!;
      edit(guide.spec);
      const planned = await planSourceUpdates({
        project,
        expectedTreeDigest: project.treeDigest,
        packageCohort: cohort,
        desiredResources: desired,
        operations: [{ kind: "update", resource: `Guide/${guide.name}` }],
        authority: authority(project),
      });
      if (!planned.ok) throw new Error(JSON.stringify(planned));
      const { tree } = planned.plan.candidate;
      return decodeSource(tree.find((entry) => entry.path === "post.md")!.bytes);
    };
    expect(await update((spec) => delete spec.description)).toBe(
      `---\ntitle: A\n---\n`.replaceAll("\n", eol) + body,
    );
    expect(await update((spec) => (spec.tags = ["x"]))).toContain(
      `description: Old${eol}tags:${eol}`,
    );
  },
);

test.each(["\n", "\r\n", "\r"])(
  "first metadata insertion keeps a headerless BOM at byte zero with %j",
  async (eol) => {
    const body = "# Original\n\nExact **body**.\n".replaceAll("\n", eol);
    const project = await projectFor(`\uFEFF${body}`);
    const desired = structuredClone(project.compilation.resources);
    const guide = desired.find((resource): resource is Guide => resource.type === "Guide")!;
    guide.spec.title = "Edited";
    const result = await planSourceUpdates({
      project,
      expectedTreeDigest: project.treeDigest,
      packageCohort: cohort,
      desiredResources: desired,
      operations: [{ kind: "update", resource: `Guide/${guide.name}` }],
      authority: authority(project),
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    const written = result.plan.candidate.tree.find((entry) => entry.path === "post.md")!.bytes;
    expect(written.slice(0, 3)).toEqual(encodeSource("\uFEFF"));
    expect(sourceMarkdownSections(written).body).toBe(body);
    expect(decodeSource(written).match(/\uFEFF/g)).toHaveLength(1);
  },
);

test.each(["title: 42", "- invalid", "title: A\ntitle: B", "title: &a A\ncustom: *a"])(
  "BOM cannot hide invalid metadata: %s",
  async (metadata) => {
    for (const eol of ["\n", "\r\n"]) {
      const raw = `\uFEFF---\n${metadata}\n---\n# Body\n`.replaceAll("\n", eol);
      expect(() => parseMarkdownFrontmatter(raw, "post.md")).toThrow(
        "Document frontmatter is invalid.",
      );
      await expect(projectFor(raw)).rejects.toThrow("Document frontmatter is invalid.");
    }
  },
);

test("BOM header parsing is consistent", () => {
  for (const eol of ["\n", "\r\n"]) {
    for (const metadata of ["", "# Café", "title: Original"]) {
      const raw = `\uFEFF---${eol}${metadata}${metadata ? eol : ""}---${eol}Body${eol}`;
      const parsed = parseMarkdownFrontmatter(raw, "post.md");
      expect(parsed).toEqual({
        frontmatter: metadata.startsWith("title:") ? { title: "Original" } : {},
        content: `Body${eol}`,
        bodyLineOffset: metadata ? 3 : 2,
      });
      const sections = sourceMarkdownSections(encodeSource(raw));
      expect(sections.body).toBe(parsed.content);
      expect(
        decodeSource(
          encodeSource(raw).slice(sections.frontmatterRange!.start, sections.frontmatterRange!.end),
        ),
      ).toBe(metadata);
    }
    expect(() =>
      parseMarkdownFrontmatter(`\uFEFF---${eol}title: 42${eol}---`, "post.md"),
    ).toThrow();
  }
});

test.each(
  ["", "\uFEFF"].flatMap((prefix) => ["insert", "delete"].map((change) => ({ prefix, change }))),
)(
  "single-line CRLF metadata $change retains document line endings with prefix $prefix",
  async ({ prefix, change }) => {
    const raw = `${prefix}---\r\n${change === "insert" ? "id: home" : "description: Summary"}\r\n---\r\n# Home\r\n`;
    const project = await projectFor(raw);
    const desired = structuredClone(project.compilation.resources);
    const guide = desired.find((resource): resource is Guide => resource.type === "Guide")!;
    if (change === "insert") guide.spec.title = "Edited";
    else delete guide.spec.description;
    const result = await planSourceUpdates({
      project,
      expectedTreeDigest: project.treeDigest,
      packageCohort: cohort,
      desiredResources: desired,
      operations: [{ kind: "update", resource: `Guide/${guide.name}` }],
      authority: authority(project),
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    const written = decodeSource(result.plan.changes[0].candidate!.bytes);
    expect(written).toBe(
      `${prefix}---\r\n${change === "insert" ? "id: home\r\ntitle: Edited" : "{}"}\r\n---\r\n# Home\r\n`,
    );
  },
);

test.each(
  ["\n", "\r\n"].flatMap((eol) =>
    ["", "\uFEFF"].flatMap((bom) =>
      [
        [" ", ""],
        ["", " "],
        ["\t", "\t"],
        [" \t", "\t "],
      ].map(([opening, closing]) => ({ eol, bom, opening, closing })),
    ),
  ),
)(
  "fence whitespace preserves authored identity and source bytes: %j",
  async ({ eol, bom, opening, closing }) => {
    const prefix = `${bom}---${opening}${eol}`;
    const header = `${prefix}id: stable${eol}title: Authored Title # Café${eol}custom: untouched${eol}---${closing}${eol}`;
    const body = `# Heading${eol}${eol}Exact Café **body**.${eol}`;
    const raw = header + body;
    const project = await projectFor(raw);
    const guide = project.compilation.resources.find(
      (resource): resource is Guide => resource.type === "Guide",
    )!;
    expect(guide.name).toBe("stable");
    expect(guide.spec.title).toBe("Authored Title");
    expect(guide.spec.content.value).toBe(body);
    const sections = sourceMarkdownSections(encodeSource(raw));
    expect(sections.body).toBe(body);
    expect(sections.frontmatterRange!.start).toBe(encodeSource(prefix).length);
    expect(sections.bodyRange.start).toBe(encodeSource(header).length);
    const title = project.documents[0].fields.find((field) => field.selector === "title")!;
    expect(decodeSource(encodeSource(raw).slice(title.value!.start, title.value!.end))).toBe(
      "Authored Title",
    );
    const request = {
      project,
      expectedTreeDigest: project.treeDigest,
      packageCohort: cohort,
      desiredResources: project.compilation.resources,
      operations: [],
      authority: authority(project),
    };
    const noOp = await planSourceUpdates(request);
    expect(noOp.ok && noOp.plan.changes).toEqual([]);
    const desired = structuredClone(project.compilation.resources);
    (desired.find((resource) => resource.type === "Guide") as Guide).spec.title = "Edited";
    const edited = await planSourceUpdates({
      ...request,
      desiredResources: desired,
      operations: [{ kind: "update", resource: "Guide/stable" }],
    });
    expect(edited.ok, JSON.stringify(edited)).toBe(true);
    if (!edited.ok) return;
    const written = edited.plan.candidate.tree.find((entry) => entry.path === "post.md")!.bytes;
    expect(decodeSource(written)).toBe(raw.replace("title: Authored Title", 'title: "Edited"'));
    expect(edited.plan.candidate.compilation.resources).toEqual(desired);
  },
);

test.each(["\n", "\r\n"])(
  "text between two rules that open the body is compiled and kept by edits, with %j",
  async (eol) => {
    const lines = (...text: string[]) => text.map((line) => line + eol).join("");
    const header = lines("---", "id: post", "title: Post", "---");
    const body = lines("---", "", "See [other](./other.md).", "", "---", "", "After");
    const project = await readSourceProject({
      tree: [
        file(
          ".topik.yaml",
          "version: 1\nnamespace: test\nsources: [{kind: collection, config: collection.yaml}]\n",
        ),
        file("collection.yaml", "id: docs\ntitle: Docs\n"),
        file("post.md", header + body),
        file("other.md", "---\nid: other\n---\n# Other\n"),
      ],
    });
    const post = (resources: typeof project.compilation.resources) =>
      resources.find(
        (resource): resource is Guide => resource.type === "Guide" && resource.name === "post",
      )!;
    const rendered = compileTopikContent(post(project.compilation.resources).spec.content.value);
    expect(rendered.ok && JSON.stringify(rendered.tree)).toMatch(/"other".*"After"/u);
    expect(
      project.documents.find((document) => document.resource === "Guide/post")!.references,
    ).toMatchObject([{ target: "Guide/other" }]);

    const edited = async (change: (guide: Guide) => void) => {
      const desired = structuredClone(project.compilation.resources);
      change(post(desired));
      const result = await planSourceUpdates({
        project,
        expectedTreeDigest: project.treeDigest,
        packageCohort: cohort,
        desiredResources: desired,
        operations: [{ kind: "update", resource: "Guide/post" }],
        authority: authority(project),
      });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      return result.ok
        ? result.plan.changes.map((entry) => decodeSource(entry.candidate!.bytes))
        : [];
    };
    expect(await edited(() => {})).toEqual([]);
    expect(await edited((guide) => (guide.spec.title = "Edited"))).toEqual([
      header.replace("title: Post", 'title: "Edited"') + body,
    ]);
    expect(
      await edited((guide) => {
        guide.spec.content.value = guide.spec.content.value.replace("After", "Changed");
      }),
    ).toEqual([header + body.replace("---", "***").replace("After", "Changed")]);
  },
);

test("links are matched to the compiled ones after a second byte order mark", async () => {
  const project = await readSourceProject({
    tree: [
      file(
        ".topik.yaml",
        "version: 1\nnamespace: test\nsources: [{kind: collection, config: collection.yaml}]\n",
      ),
      file("collection.yaml", "id: docs\ntitle: Docs\n"),
      file(
        "post.md",
        '\uFEFF\uFEFF---\nid: post\ndescription: "{% unknown %}"\n---\n---\n\n[A](./a.md)\n\n[B](./b.md)\n\n---\n',
      ),
      file("a.md", "---\nid: a\n---\n# A\n"),
      file("b.md", "---\nid: b\n---\n# B\n"),
    ],
  });
  expect(
    project.documents.find((document) => document.resource === "Guide/post")!.references,
  ).toMatchObject([
    { href: "./a.md", target: "Guide/a" },
    { href: "./b.md", target: "Guide/b" },
  ]);
});

test.each(["", "\uFEFF", "\uFEFF\uFEFF"])(
  "a body edit keeps the frontmatter and byte order marks of a file that starts with %j",
  async (marks) => {
    const header = `${marks}---\nid: post\ncustom: keep-me\n---\n`;
    const project = await projectFor(`${header}---\n\nBetween\n\n---\n\n# Post\n`);
    const document = project.documents.find((entry) => entry.resource === "Guide/post")!;
    expect(document.body!.start).toBe(encodeSource(header).length);
    const desired = structuredClone(project.compilation.resources);
    const guide = desired.find((resource): resource is Guide => resource.type === "Guide")!;
    guide.spec.content.value += "\nAdded\n";
    const result = await planSourceUpdates({
      project,
      expectedTreeDigest: project.treeDigest,
      packageCohort: cohort,
      desiredResources: desired,
      operations: [{ kind: "update", resource: "Guide/post" }],
      authority: authority(project),
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (result.ok)
      expect(decodeSource(result.plan.changes[0].candidate!.bytes)).toBe(
        `${header}***\n\nBetween\n\n---\n\n# Post\n\nAdded\n`,
      );
  },
);

test.each(["\n", "\r\n"])(
  "removing the last field keeps a block scalar before it, with a body ending in %j",
  async (eol) => {
    for (const [scalar, description] of [
      ["|+\n  one\n\n", "one\n\n"],
      [">+\n  one\n\n\n", "one\n\n\n"],
      ["|\n  one\n\n", "one\n"],
      ["|-\n  one\n", "one"],
    ]) {
      const body = "# A\n\nText.\n".replaceAll("\n", eol);
      const project = await projectFor(
        `---\nweight: -1.5\ndescription: ${scalar}tags: [x]\n---\n${body}`,
      );
      const desired = structuredClone(project.compilation.resources);
      const guide = desired.find((resource): resource is Guide => resource.type === "Guide")!;
      expect(guide.spec.description).toBe(description);
      delete guide.spec.tags;
      const result = await planSourceUpdates({
        project,
        expectedTreeDigest: project.treeDigest,
        packageCohort: cohort,
        desiredResources: desired,
        operations: [{ kind: "update", resource: `Guide/${guide.name}` }],
        authority: authority(project),
      });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (!result.ok) return;
      expect(result.plan.candidate.compilation.resources).toEqual(desired);
    }
  },
);
