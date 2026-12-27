import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { tmpdir } from "node:os";
import {
  compileManifest,
  type ManifestCompileResult,
  type ManifestSourceProvenance,
} from "../compile/manifest";
import { loadTopikManifest } from "../compile/manifest";
import type { TopikManifest } from "../config/manifest";
import { validateTopikPathSet } from "../assets/path";
import { serializeTopikJson } from "../assets/json";
import { withIsolatedSourceRoot } from "../assets/files";
import {
  FORMAT_VERSION,
  TOPIK_CONTENT_SCHEMA_VERSION,
  extractTopikAssetOccurrences,
  parseTopikResourceReference,
  rewriteTopikNavigationReferences,
  type TopikNavigationReference,
  type TopikResourceReference,
} from "@topik/content";
import type { Wiki } from "@topik/schema/wiki/v1";
import type { Course } from "@topik/schema/course/v1";
import type { Resource } from "../resource";
import {
  resolveWikiContentHref,
  resolveWikiNavigation,
  type ResolvedWikiNavigation,
} from "../wiki-navigation";
import {
  resolveCourseContentHref,
  resolveCourseNavigation,
  type CourseReferenceContext,
  type ResolvedCourseNavigation,
} from "../course-navigation";
import { sourceCourseContext } from "./course";
import { SourceTreeError } from "./diagnostics";
import { isSourceNonPageReference, sourcePathInventory } from "../reference-paths";
import { parseMarkdownFrontmatter } from "../compile/shared";
import { markdownContent, markdownFrontmatter } from "../compile/frontmatter";
import corePackage from "../../package.json" with { type: "json" };
import {
  decodeSource,
  encodeSource,
  inspectSourceSyntax,
  inspectFrontmatterSyntax,
  sourceHash,
  type SourceByteRange,
  type SourceFieldEvidence,
} from "./syntax";

export const SOURCE_WRITER_VERSION = "topik-source-writer-v1" as const;
export const SOURCE_PROJECT_LIMITS = {
  maxFiles: 10_000,
  maxFileBytes: 268_435_456,
  maxTreeBytes: 536_870_912,
} as const;
export const SOURCE_WRITER_DESCRIPTOR = {
  writer: SOURCE_WRITER_VERSION,
  manifest: 1,
  formatter: FORMAT_VERSION,
  contentSchema: TOPIK_CONTENT_SCHEMA_VERSION,
  resourceSchema: "v1",
  references: "source-links-v5",
  provenance: 8,
  graph: "authored-resource-bytes-v1",
  packageVersion: corePackage.version,
} as const;

export interface SourceTreeFile {
  path: string;
  mode: "100644" | "100755";
  bytes: Uint8Array;
}
export interface SourceDocumentProvenance {
  resource: string;
  apiVersion: Resource["apiVersion"];
  type: Resource["type"];
  name: string;
  path: string;
  config: string;
  /** The declaring source's kind, or `manifest` for a Person the project manifest declares. */
  kind: ManifestSourceProvenance["kind"] | "manifest";
  directory: string;
  sha256: string;
  mode: SourceTreeFile["mode"];
  body?: SourceByteRange;
  frontmatter?: SourceByteRange;
  fields: readonly SourceFieldEvidence[];
  fieldOrigins: readonly SourceFieldOrigin[];
  /** Context travels with immutable saved source; a later source move must not reinterpret it. */
  sourceContext: {
    path: string;
    extension: string;
    /** Key in SourceProject.wikiContexts; retain that snapshot with saved content. */
    wiki?: string;
    /** Key in SourceProject.courseContexts for a Course page's immutable saved links. */
    course?: string;
  };
  references: readonly (TopikNavigationReference & {
    target?: string;
    search?: string;
    hash?: string;
  })[];
  /** Complete derived Asset identity closure for this compiled resource. */
  assetReferences: readonly string[];
}
export interface SourceFieldOrigin {
  field: string;
  origin: "explicit" | "derived" | "inherited" | "default";
  path?: string;
  selector?: string;
  range?: SourceByteRange;
}
export interface SourceConfigurationProvenance {
  path: string;
  sha256: string;
  mode: SourceTreeFile["mode"];
  fields: readonly SourceFieldEvidence[];
  insertion: number;
}
export interface SourceProject {
  tree: readonly SourceTreeFile[];
  treeDigest: string;
  manifest: TopikManifest;
  manifestSha256: string;
  compilation: ManifestCompileResult;
  documents: readonly SourceDocumentProvenance[];
  configurations: readonly SourceConfigurationProvenance[];
  wikiContexts: Readonly<Record<string, Wiki>>;
  courseContexts: Readonly<Record<string, CourseReferenceContext>>;
  descriptor: typeof SOURCE_WRITER_DESCRIPTOR;
}

/** A normalized complete tree is required; omitted paths never imply ownership or absence. */
export function snapshotSourceTree(input: readonly SourceTreeFile[]): SourceTreeFile[] {
  if (input.length > SOURCE_PROJECT_LIMITS.maxFiles)
    throw new SourceTreeError("Source tree exceeds file limit", {
      limit: SOURCE_PROJECT_LIMITS.maxFiles,
      count: input.length,
      unit: "files",
    });
  const seen = new Set<string>();
  let bytes = 0;
  for (const file of input) {
    if (
      seen.has(file.path) ||
      (file.mode !== "100644" && file.mode !== "100755") ||
      !(file.bytes instanceof Uint8Array)
    )
      throw new SourceTreeError("Source tree requires unique regular files with bounded bytes");
    if (file.bytes.length > SOURCE_PROJECT_LIMITS.maxFileBytes)
      throw new SourceTreeError("Source tree holds a file over the file byte limit", {
        limit: SOURCE_PROJECT_LIMITS.maxFileBytes,
        count: file.bytes.length,
        unit: "bytes",
      });
    seen.add(file.path);
    bytes += file.bytes.length;
  }
  if (bytes > SOURCE_PROJECT_LIMITS.maxTreeBytes)
    throw new SourceTreeError("Source tree exceeds its aggregate byte limit", {
      limit: SOURCE_PROJECT_LIMITS.maxTreeBytes,
      count: bytes,
      unit: "bytes",
    });
  if (!validateTopikPathSet(input.map((file) => file.path)).ok)
    throw new SourceTreeError("Source tree exceeds limits or contains unsafe/colliding paths");
  const tree = input.map((file) => ({
    path: file.path,
    mode: file.mode,
    bytes: new Uint8Array(file.bytes),
  }));
  return tree.sort((left, right) => compareSourcePaths(left.path, right.path));
}
export function digestSourceTree(tree: readonly SourceTreeFile[]): string {
  return sourceHash(
    encodeSource(
      serializeTopikJson(
        snapshotSourceTree(tree).map((file) => ({
          path: file.path,
          mode: file.mode,
          size: file.bytes.length,
          sha256: sourceHash(file.bytes),
        })),
      ),
    ),
  );
}

/** Seal the exact desired authoring graph without parsing or formatting its content. */
export function digestSourceResourceGraph(resources: readonly Resource[]): string {
  return sourceHash(
    encodeSource(
      serializeTopikJson(resources.map((resource) => serializeTopikJson(resource)).sort()),
    ),
  );
}

/** Source paths in UTF-8 byte order, the order of every planned tree and change list. */
export function compareSourcePaths(left: string, right: string): number {
  return Buffer.compare(encodeSource(left), encodeSource(right));
}

export async function withSourceScratch<T>(
  tree: readonly SourceTreeFile[],
  action: (dir: string) => Promise<T>,
): Promise<T> {
  const snapshot = snapshotSourceTree(tree);
  const dir = await mkdtemp(join(tmpdir(), "topik-source-project-"));
  try {
    for (const file of snapshot) {
      const target = join(dir, file.path);
      // `target` uses platform separators; posix.dirname would yield "." on Windows.
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.bytes, {
        flag: "wx",
        mode: file.mode === "100755" ? 0o755 : 0o644,
      });
    }
    // The tree is the whole source: a repository above the temporary directory does not apply.
    return await withIsolatedSourceRoot(dir, () => action(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function sourceMarkdownSections(bytes: Uint8Array) {
  const raw = decodeSource(bytes);
  // Compilation decodes away one byte order mark, so its text can start with a second one.
  const text = raw.replace(/^\uFEFF/u, "");
  const offset = (index: number) =>
    encodeSource(raw.slice(0, raw.length - text.length + index)).length;
  const match = markdownFrontmatter(text);
  const content = markdownContent(text);
  if (!match)
    return {
      raw,
      body: content,
      content,
      bodyRange: { start: offset(text.length - content.length), end: bytes.length },
    };
  return {
    raw,
    /** The body as written in the file. */
    body: match.content,
    /** The body as compiled, of the same length. */
    content,
    bodyRange: { start: offset(match.bodyStart), end: bytes.length },
    frontmatter: match.frontmatter,
    frontmatterRange: {
      start: offset(match.start),
      end: offset(match.end),
    },
  };
}

/** Inspection compiles exactly the manifest tree and retains original documents and byte ranges. */
export async function readSourceProject(input: {
  tree: readonly SourceTreeFile[];
}): Promise<SourceProject> {
  const tree = snapshotSourceTree(input.tree);
  const pathInventory = sourcePathInventory(tree.map((file) => file.path));
  const byPath = new Map(tree.map((file) => [file.path, file]));
  const { manifest, compilation } = await withSourceScratch(tree, async (dir) => ({
    manifest: await loadTopikManifest(dir),
    compilation: await compileManifest({ dir }),
  }));
  const configurations: SourceConfigurationProvenance[] = [];
  const configValues = new Map<string, Record<string, unknown>>();
  for (const path of [".topik.yaml", ...manifest.sources.map((source) => source.config)]) {
    const file = byPath.get(path)!;
    const syntax = inspectSourceSyntax(decodeSource(file.bytes), path.endsWith(".json"));
    configValues.set(path, syntax.value);
    const fields = [...syntax.fields.values()];
    // A Person addition to a manifest without `persons` inserts the key at the end.
    if (path === ".topik.yaml" && !syntax.fields.has("persons"))
      fields.push({ selector: "persons", insertion: syntax.insertion });
    if (path !== ".topik.yaml")
      for (const selector of [
        "title",
        "description",
        "labels",
        "navigation",
        "theme",
        "slug",
        "authors",
        "modules",
      ])
        if (!syntax.fields.has(selector)) fields.push({ selector, insertion: syntax.insertion });
    for (const [prefix, keys] of [
      ["theme/", ["colors", "appearance"]],
      ["theme/colors/", ["primary", "light", "dark"]],
      ["theme/appearance/", ["default"]],
    ] as const) {
      // A sequence has the same `+` selector, but no keys.
      if (!syntax.maps.has(prefix)) continue;
      const { insertion } = syntax.fields.get(`${prefix}+`)!;
      for (const key of keys)
        if (!syntax.fields.has(`${prefix}${key}`))
          fields.push({ selector: `${prefix}${key}`, insertion });
    }
    configurations.push({
      path,
      sha256: sourceHash(file.bytes),
      mode: file.mode,
      fields,
      insertion: syntax.insertion,
    });
  }
  const documents: SourceDocumentProvenance[] = [];
  const wikiContexts: Record<string, Wiki> = Object.fromEntries(
    compilation.resources
      .filter((resource): resource is Wiki => resource.type === "Wiki")
      .map((wiki) => [`Wiki/${wiki.name}`, structuredClone(wiki)]),
  );
  const resources = new Map(
    compilation.resources.map((resource) => [`${resource.type}/${resource.name}`, resource]),
  );
  const courseContexts: Record<string, CourseReferenceContext> = {};
  for (const source of compilation.provenance) {
    if (source.kind !== "course") continue;
    const course = compilation.resources.find(
      (resource): resource is Course =>
        resource.type === "Course" &&
        Object.hasOwn(source.sourcePathsByResource, `Course/${resource.name}`),
    );
    if (!course) throw new TypeError("Course source provenance has no Course resource");
    courseContexts[`Course/${course.name}`] = sourceCourseContext(
      compilation.resources,
      course,
      new Map(Object.entries(source.sourcePathsByResource)),
      source.directory,
    );
  }
  // Every page of a Wiki or Course shares one resolved navigation, so resolve each once.
  const wikiNavigation = new Map<Wiki, ResolvedWikiNavigation>();
  const courseNavigation = new Map<CourseReferenceContext, ResolvedCourseNavigation>();
  const compiledReferences = new Map<string, Map<string, TopikResourceReference>>();
  for (const reference of compilation.references) {
    let positions = compiledReferences.get(reference.resource);
    if (!positions) compiledReferences.set(reference.resource, (positions = new Map()));
    positions.set(reference.position, reference.reference);
  }
  for (const source of compilation.provenance) {
    for (const [resource, path] of Object.entries(source.sourcePathsByResource)) {
      const file = byPath.get(path)!;
      if (!file) throw new TypeError("Compiler provenance is outside the source inventory");
      const portable = resources.get(resource)!;
      if (!portable) throw new TypeError("Compiler provenance has no resource");
      const wikiResource =
        portable.type === "WikiPage" ? resources.get(`Wiki/${portable.spec.wiki}`) : undefined;
      const wiki = wikiResource?.type === "Wiki" ? wikiResource : undefined;
      const module =
        portable.type === "CoursePage"
          ? resources.get(`CourseModule/${portable.spec.module}`)
          : undefined;
      const courseResource =
        module?.type === "CourseModule" ? resources.get(`Course/${module.spec.course}`) : undefined;
      const course = courseResource?.type === "Course" ? courseResource : undefined;
      const assets =
        portable.type === "Guide" || portable.type === "WikiPage" || portable.type === "CoursePage"
          ? extractTopikAssetOccurrences(portable.spec.content.value, {
              includeGenericLinkCandidates: true,
            }).filter((occurrence) => occurrence.kind === "asset")
          : [];
      const base = {
        resource,
        apiVersion: portable.apiVersion,
        type: portable.type,
        name: portable.name,
        path,
        config: source.config,
        kind: source.kind,
        directory: source.directory,
        sha256: sourceHash(file.bytes),
        mode: file.mode,
        sourceContext: {
          path: posix.relative(source.directory, path),
          extension: posix.extname(path),
          ...(wiki ? { wiki: `Wiki/${wiki.name}` } : {}),
          ...(course ? { course: `Course/${course.name}` } : {}),
        },
        assetReferences: [
          ...new Set(assets.map((occurrence) => occurrence.reference.slice(6))),
        ].sort(),
      };
      const configuration = configurations.find((config) => config.path === source.config)!;
      if (path === source.config) {
        documents.push({
          ...base,
          fields: [],
          fieldOrigins: configurationOrigins(portable, configuration),
          references: [],
        });
        continue;
      }
      const courseContext = course ? courseContexts[`Course/${course.name}`] : undefined;
      let resolvedWiki = wiki ? wikiNavigation.get(wiki) : undefined;
      if (wiki && !resolvedWiki) {
        resolvedWiki = resolveWikiNavigation(wiki.spec.navigation ?? []);
        wikiNavigation.set(wiki, resolvedWiki);
      }
      let resolvedCourse = courseContext ? courseNavigation.get(courseContext) : undefined;
      if (courseContext && !resolvedCourse) {
        resolvedCourse = resolveCourseNavigation(courseContext);
        courseNavigation.set(courseContext, resolvedCourse);
      }
      const markdown = sourceMarkdownSections(file.bytes);
      let fields: SourceFieldEvidence[] = [];
      let metadata: Record<string, unknown> = {};
      if (markdown.frontmatter !== undefined && markdown.frontmatterRange) {
        try {
          const syntax = inspectFrontmatterSyntax(markdown.frontmatter);
          metadata = syntax.value;
          fields = [...syntax.fields.values()].map((field) => ({
            ...field,
            insertion: field.insertion + markdown.frontmatterRange!.start,
            ...(field.value
              ? {
                  value: {
                    start: field.value.start + markdown.frontmatterRange!.start,
                    end: field.value.end + markdown.frontmatterRange!.start,
                  },
                }
              : {}),
            ...(field.entry
              ? {
                  entry: {
                    start: field.entry.start + markdown.frontmatterRange!.start,
                    end: field.entry.end + markdown.frontmatterRange!.start,
                  },
                }
              : {}),
          }));
        } catch {
          /* Frontmatter the syntax inspector cannot map stays intact; edits must admit it. */
          metadata = parseMarkdownFrontmatter(markdown.raw, path).frontmatter;
        }
      }
      documents.push({
        ...base,
        body: markdown.bodyRange,
        ...(markdown.frontmatterRange ? { frontmatter: markdown.frontmatterRange } : {}),
        fields,
        fieldOrigins: markdownOrigins(
          portable,
          path,
          fields,
          metadata,
          markdown.bodyRange,
          configValues.get(source.config)!,
          configuration,
        ),
        references: sourceReferences(
          markdown.content,
          portable.name,
          compiledReferences.get(resource) ?? new Map(),
          new Set(
            assets
              .filter((occurrence) => occurrence.slot === "link.href")
              .map((occurrence) => occurrence.treePath.join("/")),
          ),
          { path, directory: source.directory, paths: pathInventory },
          resolvedWiki,
          resolvedCourse,
        ),
      });
    }
  }
  // Persons are records in the project manifest, outside every source.
  const manifestFile = byPath.get(".topik.yaml")!;
  const manifestConfiguration = configurations.find((config) => config.path === ".topik.yaml")!;
  for (const person of compilation.resources)
    if (person.type === "Person")
      documents.push({
        resource: `Person/${person.name}`,
        apiVersion: person.apiVersion,
        type: person.type,
        name: person.name,
        path: ".topik.yaml",
        config: ".topik.yaml",
        kind: "manifest",
        directory: "",
        sha256: sourceHash(manifestFile.bytes),
        mode: manifestFile.mode,
        sourceContext: { path: ".topik.yaml", extension: ".yaml" },
        assetReferences: [],
        fields: [],
        fieldOrigins: configurationOrigins(person, manifestConfiguration),
        references: [],
      });
  return {
    tree,
    treeDigest: digestSourceTree(tree),
    manifest,
    manifestSha256: sourceHash(byPath.get(".topik.yaml")!.bytes),
    compilation,
    documents,
    configurations,
    wikiContexts,
    courseContexts,
    descriptor: SOURCE_WRITER_DESCRIPTOR,
  };
}

function origin(
  field: string,
  kind: SourceFieldOrigin["origin"],
  path?: string,
  selector?: string,
  fields: readonly SourceFieldEvidence[] = [],
  range?: SourceByteRange,
): SourceFieldOrigin {
  const value = fields.find((evidence) => evidence.selector === selector)?.value;
  return {
    field,
    origin: kind,
    ...(path ? { path } : {}),
    ...(selector ? { selector } : {}),
    ...((value ?? range) ? { range: value ?? range } : {}),
  };
}

function configurationOrigins(
  resource: Resource,
  config: SourceConfigurationProvenance,
): SourceFieldOrigin[] {
  const prefix =
    resource.type === "Person"
      ? `persons/${encodeURIComponent(resource.name)}/`
      : resource.type === "CourseModule"
        ? `modules/${encodeURIComponent(resource.name)}/`
        : "";
  const explicit = (field: string, selector: string) =>
    origin(
      field,
      config.fields.some((evidence) => evidence.selector === selector && evidence.value)
        ? "explicit"
        : "default",
      config.path,
      selector,
      config.fields,
    );
  const result = [
    explicit("name", `${prefix}id`),
    resource.type === "Person" ||
    resource.type === "Course" ||
    resource.type === "CourseModule" ||
    resource.type === "Wiki"
      ? explicit("labels", `${prefix}labels`)
      : origin("labels", "default"),
  ];
  for (const field of resource.type === "Person"
    ? ["name", "email", "bio"]
    : resource.type === "Course"
      ? ["title", "slug", "description", "authors", "modules"]
      : resource.type === "CourseModule"
        ? ["title", "slug", "pages", "description"]
        : ["title", "description", "navigation", "theme"])
    result.push(
      explicit(
        `spec/${field}`,
        `${prefix}${resource.type === "Person" ? "spec/" : ""}${encodeURIComponent(field)}`,
      ),
    );
  if (resource.type === "CourseModule")
    result.push(origin("spec/course", "inherited", config.path, "id", config.fields));
  return result;
}

function markdownOrigins(
  resource: Resource,
  path: string,
  fields: readonly SourceFieldEvidence[],
  metadata: Record<string, unknown>,
  body: SourceByteRange,
  config: Record<string, unknown>,
  configuration: SourceConfigurationProvenance,
): SourceFieldOrigin[] {
  const has = (selector: string) =>
    fields.some((field) => field.selector === selector && field.value);
  const explicit = (field: string, selector: string, interpreted = true) =>
    origin(
      field,
      interpreted && Object.hasOwn(metadata, selector) ? "explicit" : "default",
      path,
      interpreted ? selector : undefined,
      fields,
    );
  const result = [
    origin("name", has("id") ? "explicit" : "derived", path, has("id") ? "id" : undefined, fields),
    explicit("labels", "labels"),
    typeof metadata.title === "string"
      ? explicit("spec/title", "title")
      : origin("spec/title", "derived", path, undefined, [], body),
    explicit(
      "spec/description",
      "description",
      typeof metadata.description === "string" || metadata.description === null,
    ),
    origin("spec/content", "explicit", path, undefined, [], body),
  ];
  if (resource.type === "WikiPage")
    result.push(origin("spec/wiki", "inherited", configuration.path, "id", configuration.fields));
  if (resource.type === "Guide") {
    result.push(
      has("slug") ? explicit("spec/slug", "slug") : origin("spec/slug", "derived", path),
      explicit("spec/authors", "authors", resource.spec.authors !== undefined),
    );
    const inherited = Array.isArray(config.tags) && metadata.inheritTags !== false;
    if (inherited)
      result.push(
        origin("spec/tags", "inherited", configuration.path, "tags", configuration.fields),
      );
    const explicitTags = Array.isArray(metadata.tags);
    if (explicitTags) result.push(explicit("spec/tags", "tags"));
    if (!inherited && !explicitTags) result.push(origin("spec/tags", "default"));
  }
  if (resource.type === "CoursePage") {
    result.push(
      explicit("spec/slug", "slug"),
      explicit("spec/authors", "authors", resource.spec.authors !== undefined),
    );
    result.push(
      origin(
        "spec/module",
        "inherited",
        configuration.path,
        `modules/${encodeURIComponent(resource.spec.module)}/pages/${encodeURIComponent(posix.relative(posix.dirname(configuration.path), path).replace(/\.mdx?$/i, ""))}`,
        configuration.fields,
      ),
    );
  }
  return result;
}

function sourceReferences(
  source: string,
  name: string,
  compiled: ReadonlyMap<string, TopikResourceReference>,
  assetPositions: ReadonlySet<string>,
  sourceContext: { path: string; directory: string; paths: ReadonlySet<string> },
  resolved?: ResolvedWikiNavigation,
  courseNavigation?: ResolvedCourseNavigation,
): SourceDocumentProvenance["references"] {
  const references: Array<
    TopikNavigationReference & { target?: string; search?: string; hash?: string }
  > = [];
  const inspected = rewriteTopikNavigationReferences(source, (reference) => {
    // Preserve the compiler's per-occurrence download identity. A route lookup must not
    // turn its authored file path into provenance for a different page link.
    if (
      (reference.kind === "link" && assetPositions.has(reference.position)) ||
      isSourceNonPageReference(
        reference,
        sourceContext.path,
        sourceContext.directory,
        sourceContext.paths,
      )
    ) {
      references.push(reference);
      return undefined;
    }
    const identity =
      compiled.get(reference.position) ?? parseTopikResourceReference(reference.href);
    const target = resolved ? resolveWikiContentHref(reference.href, name, resolved) : undefined;
    const courseTarget = courseNavigation
      ? resolveCourseContentHref(reference.href, name, courseNavigation)
      : undefined;
    references.push({
      ...reference,
      ...(identity
        ? {
            target: `${identity.type}/${identity.name}`,
            search: identity.search,
            hash: identity.hash,
          }
        : target
          ? { target: `WikiPage/${target.page.page}`, search: target.search, hash: target.hash }
          : courseTarget
            ? {
                target: `CoursePage/${courseTarget.page.page}`,
                search: courseTarget.search,
                hash: courseTarget.hash,
              }
            : {}),
    });
    return undefined;
  });
  if (!inspected.ok) throw new TypeError("Source reference provenance cannot be inspected");
  return references;
}
