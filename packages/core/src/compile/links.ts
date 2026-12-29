import type {
  AnalyzeTopikContentResult,
  TopikContentDiagnostic,
  TopikContentLink,
  TopikAnchor,
  TopikResourceReference,
} from "@topik/content";
import {
  parseTopikResourceReference,
  serializeTopikResourceReference,
  topikLinkDiagnosticMessage,
  validateTopikAssetReference,
} from "@topik/content";
import { posix } from "node:path";
import {
  classifyPortableNavigationPath,
  createPortableReadSession,
  readPortableAssetFileInSession,
  type PortableReadSession,
} from "../assets/files";
import { preferOwnSource, resolveSourceReferencePath } from "../reference-paths";
import { folderLandingCandidates, isFolderHref, resolveDeclaredPublicRoute } from "../folder-links";
import {
  resolveCourseContentHref,
  resolveCourseNavigation,
  type ResolvedCourseNavigation,
} from "../course-navigation";
import type { SourceResource } from "../resource";
import { createContentMemo, type ContentMemo } from "./content-memo";
import { isResourceName } from "../resource-names";
import { PublicCompileError } from "./public-errors";
import {
  linkValidationPolicy,
  withFileLines,
  type CompileValidationOptions,
  type LinkValidationPolicy,
} from "./shared";
import {
  resolveWikiContentHref,
  resolveWikiNavigation,
  type ResolvedWikiNavigation,
} from "../wiki-navigation";

/** Optional application-provided catalogue; Topik never fetches targets. */
export interface CompileResourceReferenceTarget {
  type: TopikResourceReference["type"];
  name: string;
  /** Published heading and accordion IDs, when known. Without them a fragment remains deferred. */
  headings?: readonly string[];
}

export interface CompiledResourceReference {
  resource: string;
  sourcePath: string;
  kind: "link" | "card";
  position: string;
  /** The original authored destination, retained for source round trips. */
  href: string;
  reference: TopikResourceReference;
  status: "verified" | "deferred" | "invalid";
}

export interface CompileResourceLinksInput {
  rootDir: string;
  resources: readonly SourceResource[];
  sourcePathsByResource: Readonly<Record<string, string>>;
  sourceDirectoriesByResource?: Readonly<Record<string, string>>;
  /**
   * The configuration path that declares each document. When several sources read one file, a
   * link to it selects the page of the linking document's own source. Without this, all
   * documents count as one source.
   */
  sourceConfigsByResource?: Readonly<Record<string, string>>;
  referenceTargets?: readonly CompileResourceReferenceTarget[];
  /** @internal Source round-trip comparison may already contain compiled Asset locators. */
  allowCompiledAssetReferences?: boolean;
  validation?: CompileValidationOptions;
  /** @internal Lines before each document's body, so diagnostics count file lines. */
  bodyLinesByResource?: Readonly<Record<string, number>>;
  /**
   * @internal Documents whose content failed validation, with their source paths. Links to them
   * resolve, so lint reports no missing target, but their own links and anchors are not checked.
   */
  unvalidatedDocuments?: readonly { resource: SourceResource; sourcePath: string }[];
}

type DocumentResource = Extract<SourceResource, { type: "WikiPage" | "Guide" | "CoursePage" }>;
type ReferenceResource = DocumentResource;

/** Resolve document identity after all declared sources have been discovered, before Assets. */
export async function compileResourceLinks(input: CompileResourceLinksInput): Promise<{
  resources: SourceResource[];
  diagnostics: TopikContentDiagnostic[];
  references: CompiledResourceReference[];
}> {
  return compileResourceLinksInSession(createPortableReadSession(), input);
}

/** @internal Link compilation sharing repository evidence with the rest of a build. */
export async function compileResourceLinksInSession(
  session: PortableReadSession,
  input: CompileResourceLinksInput,
  memo: ContentMemo = createContentMemo(),
): Promise<{
  resources: SourceResource[];
  diagnostics: TopikContentDiagnostic[];
  references: CompiledResourceReference[];
}> {
  const policy = linkValidationPolicy(input.validation);
  const diagnostics: TopikContentDiagnostic[] = [];
  const references: CompiledResourceReference[] = [];
  const analyses = new Map<string, AnalyzeTopikContentResult>();
  const localTargets = new Map<string, ReferenceResource>();
  const targetsByPath = new Map<string, ReferenceResource[]>();
  const targetsByExtensionlessPath = new Map<string, ReferenceResource[]>();
  const catalogues = new Map<string, CompileResourceReferenceTarget[]>();
  const navigation = new Map<string, ResolvedWikiNavigation>();
  const courseNavigationByPage = new Map<string, ResolvedCourseNavigation>();
  const byKey = (left: DocumentResource, right: DocumentResource) => {
    const leftKey = resourceKey(left);
    const rightKey = resourceKey(right);
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  };
  const documents = input.resources.filter(isDocumentResource).sort(byKey);
  const sourcePathsByResource: Record<string, string> = { ...input.sourcePathsByResource };
  const unvalidated = new Set<string>();
  for (const { resource, sourcePath } of input.unvalidatedDocuments ?? []) {
    const key = resourceKey(resource);
    if (!isDocumentResource(resource) || sourcePathsByResource[key] !== undefined) continue;
    sourcePathsByResource[key] = sourcePath;
    unvalidated.add(key);
  }
  // Every document a link can name, including those that failed validation.
  const linkTargets = [
    ...documents,
    ...(input.unvalidatedDocuments ?? [])
      .map(({ resource }) => resource)
      .filter(
        (resource): resource is DocumentResource =>
          isDocumentResource(resource) && unvalidated.has(resourceKey(resource)),
      ),
  ].sort(byKey);

  for (const resource of input.resources) {
    if (resource.type === "Wiki")
      navigation.set(resource.name, resolveWikiNavigation(resource.spec.navigation ?? []));
  }
  for (const resource of linkTargets) {
    const key = resourceKey(resource);
    const sourcePath = sourcePathsByResource[key];
    if (sourcePath === undefined || resource.spec.content.format !== "topik") continue;
    if (!unvalidated.has(key))
      analyses.set(key, memo.analyze(resource.spec.content.value, sourcePath));
    localTargets.set(key, resource);
    const targets = targetsByPath.get(sourcePath) ?? [];
    targets.push(resource);
    targetsByPath.set(sourcePath, targets);
    const extensionlessPath = stripMarkdownExtension(sourcePath);
    const extensionlessTargets = targetsByExtensionlessPath.get(extensionlessPath) ?? [];
    extensionlessTargets.push(resource);
    targetsByExtensionlessPath.set(extensionlessPath, extensionlessTargets);
  }
  for (const target of admitReferenceTargets(input.referenceTargets)) {
    const key = resourceKey(target);
    const entries = catalogues.get(key) ?? [];
    entries.push(target);
    catalogues.set(key, entries);
  }
  for (const course of input.resources.filter((resource) => resource.type === "Course")) {
    const modules = input.resources.filter(
      (resource): resource is Extract<SourceResource, { type: "CourseModule" }> =>
        resource.type === "CourseModule" && resource.spec.course === course.name,
    );
    const moduleNames = new Set(modules.map((module) => module.name));
    const pages = linkTargets.filter(
      // Like the analysis loop above, pages without a source binding take no part in routing.
      (resource): resource is Extract<DocumentResource, { type: "CoursePage" }> =>
        resource.type === "CoursePage" &&
        moduleNames.has(resource.spec.module) &&
        sourcePathsByResource[resourceKey(resource)] !== undefined,
    );
    const resolved = resolveCourseNavigation({
      course: course.name,
      modules: modules.map((module) => ({ name: module.name, slug: module.spec.slug })),
      pages: pages.map((page) => {
        const key = resourceKey(page);
        const directory = input.sourceDirectoriesByResource?.[key] ?? "";
        const path = stripMarkdownExtension(sourcePathsByResource[key]);
        return {
          name: page.name,
          module: page.spec.module,
          slug: page.spec.slug,
          sourcePath: directory ? path.slice(directory.length + 1) : path,
        };
      }),
    });
    for (const page of pages) courseNavigationByPage.set(page.name, resolved);
  }

  const existingPaths = new Map<string, boolean>();
  const directories = new Map<string, boolean>();
  const isDirectory = async (path: string): Promise<boolean> => {
    let result = directories.get(path);
    if (result === undefined) {
      result =
        path === "" ||
        (await classifyPortableNavigationPath({
          root: input.rootDir,
          path,
          fileSafety: session.fileSafety,
        })) === "directory";
      directories.set(path, result);
    }
    return result;
  };
  const hasNonPageFile = async (path: string): Promise<boolean> => {
    let exists = existingPaths.get(path);
    if (exists === undefined) {
      if (await isDirectory(path)) return false;
      const proof = await readPortableAssetFileInSession(session, { root: input.rootDir, path });
      exists =
        proof?.ok === true ||
        proof?.diagnostics.some((diagnostic) => diagnostic.id !== "TOPIK_ASSET_FILE_MISSING") ===
          true;
      existingPaths.set(path, exists);
    }
    return exists;
  };
  const compiledByKey = new Map<string, DocumentResource>();
  for (const resource of documents) {
    const key = resourceKey(resource);
    const sourcePath = sourcePathsByResource[key];
    const analysis = analyses.get(key);
    if (!analysis || sourcePath === undefined) continue;
    // Diagnostics for this document count body lines until they are shifted to file lines.
    // Each call shifts only what was added since the previous one.
    let firstDiagnostic = diagnostics.length;
    const toFileLines = () => {
      diagnostics.push(
        ...withFileLines(diagnostics.splice(firstDiagnostic), input.bodyLinesByResource?.[key]),
      );
      for (const diagnostic of diagnostics.slice(firstDiagnostic))
        diagnosticResources.set(diagnostic, { type: resource.type, name: resource.name });
      firstDiagnostic = diagnostics.length;
    };
    const directory = input.sourceDirectoriesByResource?.[key] ?? "";
    const isOwnSource = (target: ReferenceResource) =>
      input.sourceConfigsByResource?.[resourceKey(target)] === input.sourceConfigsByResource?.[key];
    const replacements = new Map<
      string,
      { reference: TopikResourceReference; status: CompiledResourceReference["status"] }
    >();

    for (const link of analysis.links) {
      const explicit = parseTopikResourceReference(link.href);
      if (explicit) {
        const targetKey = resourceKey(explicit);
        const target = localTargets.get(targetKey);
        const entries = catalogues.get(targetKey);
        let status: CompiledResourceReference["status"] = "deferred";
        // A target whose content failed validation has no anchors to check yet.
        if (target && !unvalidated.has(targetKey)) {
          status = validateFragment(
            explicit.hash,
            analyses.get(targetKey)?.anchors ?? [],
            link,
            policy,
            diagnostics,
          );
        } else if (entries?.length === 1) {
          const headings = entries[0].headings;
          status =
            explicit.hash && headings === undefined
              ? "deferred"
              : validateFragment(
                  explicit.hash,
                  (headings ?? []).map((id) => ({ id })),
                  link,
                  policy,
                  diagnostics,
                );
        } else if (entries && entries.length > 1) {
          status = "invalid";
          appendLinkDiagnostic("link-reference-ambiguous", link, policy, diagnostics);
        }
        replacements.set(navigationReferenceKey(link), { reference: explicit, status });
        continue;
      }
      if (NON_PAGE_SCHEME.test(link.href) || link.href.startsWith("//")) continue;
      if (link.href.startsWith("#")) {
        // A fragment-only destination names this document, whatever kind of link holds it.
        if (link.href !== "#")
          validateFragment(link.href.slice(1), analysis.anchors, link, policy, diagnostics);
        continue;
      }
      const path = resolveSourceReferencePath(link.href, sourcePath, directory);
      const markdown = /\.(?:mdx?|markdown)$/i.test(path ?? link.href.split(/[?#]/, 1)[0]);
      const extensionless = path !== undefined && posix.extname(path) === "";
      const folderSpelling = isFolderHref(link.href);
      if (folderSpelling && path === undefined) {
        appendLinkDiagnostic("link-page-not-found", link, policy, diagnostics);
        continue;
      }
      // Extensionless absolute links retain their public-route contract. An explicit
      // trailing slash instead selects a configuration-relative source folder.
      const routeNavigation =
        resource.type === "CoursePage"
          ? courseNavigationByPage.get(resource.name)
          : resource.type === "WikiPage"
            ? navigation.get(resource.spec.wiki)
            : undefined;
      const routeTarget = routeNavigation
        ? resolveDeclaredPublicRoute<{ page: string }>(
            link.href,
            routeNavigation.pageByRoute,
            resource.type === "WikiPage",
          )
        : undefined;
      const folder =
        path !== undefined &&
        !routeTarget &&
        ((folderSpelling && (resource.type !== "Guide" || !link.href.startsWith("/"))) ||
          (await isDirectory(path)));
      const landingPages =
        folder && path !== undefined
          ? preferOwnSource(
              folderLandingCandidates(path, targetsByExtensionlessPath).flat(),
              isOwnSource,
            )
          : [];
      if (folder && landingPages.length !== 1) {
        appendLinkDiagnostic(
          landingPages.length ? "link-reference-ambiguous" : "link-page-not-found",
          link,
          policy,
          diagnostics,
        );
        continue;
      }
      if (!folder && path !== undefined && extensionless && link.kind === "link") {
        const asset = validateTopikAssetReference(link.href);
        // A real download keeps its Asset semantics even when a document shares its stem.
        // Leave unsupported files to the Asset pipeline so its safety checks still apply.
        if (asset.valid && asset.kind === "local" && (await hasNonPageFile(path))) continue;
      }
      const candidates = preferOwnSource(
        (path === undefined || (link.href.startsWith("/") && !markdown)
          ? undefined
          : markdown
            ? targetsByPath.get(path)
            : extensionless
              ? targetsByExtensionlessPath.get(path)
              : undefined) ?? [],
        isOwnSource,
      );
      // A declared virtual route does not need to be a valid physical filename.
      let target = routeTarget
        ? localTargets.get(`${resource.type}/${routeTarget.page}`)
        : folder
          ? landingPages[0]
          : candidates.length === 1
            ? candidates[0]
            : undefined;
      // The root route has no portable file path; admit only the literal route, not
      // paths that normalize outside the source root and happen to resolve to it as URLs.
      const rootRoute = link.href.split(/[?#]/, 1)[0] === "/";
      if (
        !target &&
        (rootRoute || (path !== undefined && !markdown)) &&
        resource.type === "WikiPage"
      ) {
        const resolved = navigation.get(resource.spec.wiki);
        const wikiTarget = resolved && resolveWikiContentHref(link.href, resource.name, resolved);
        // Dotted logical sources remain page aliases unless a real download owns
        // the link. Cards retain page semantics, as they do for Course sources.
        if (
          wikiTarget &&
          (rootRoute ||
            extensionless ||
            link.kind === "card" ||
            (path !== undefined && !(await hasNonPageFile(path))))
        )
          target = localTargets.get(`WikiPage/${wikiTarget.page.page}`);
      }
      if (!target && path !== undefined && !markdown && resource.type === "CoursePage") {
        const resolved = courseNavigationByPage.get(resource.name);
        const courseTarget =
          resolved && resolveCourseContentHref(link.href, resource.name, resolved);
        // Logical Course sources may contain dots. Actual non-Markdown files
        // retain download precedence for links, while cards identify pages.
        if (
          courseTarget &&
          (extensionless || link.kind === "card" || !(await hasNonPageFile(path)))
        )
          target = localTargets.get(`CoursePage/${courseTarget.page.page}`);
      }
      if (target) {
        const url = new URL(link.href, LINK_BASE);
        const reference: TopikResourceReference = {
          type: target.type,
          name: target.name,
          search: url.search,
          hash: url.hash.slice(1),
        };
        const status = unvalidated.has(resourceKey(target))
          ? "deferred"
          : validateFragment(
              reference.hash,
              analyses.get(resourceKey(target))?.anchors ?? [],
              link,
              policy,
              diagnostics,
            );
        replacements.set(navigationReferenceKey(link), { reference, status });
        continue;
      }
      // Guides declare no routes, so a root-relative URL can name an application page.
      if (resource.type === "Guide" && !markdown && link.href.startsWith("/")) continue;
      if (!markdown && path !== undefined && link.kind === "link") {
        if (await hasNonPageFile(path)) continue;
      }
      appendLinkDiagnostic(
        candidates.length > 1 ? "link-reference-ambiguous" : "link-page-not-found",
        link,
        policy,
        diagnostics,
      );
    }

    toFileLines();
    if (replacements.size === 0) continue;
    const hrefs = new Map(
      [...replacements].map(([linkKey, { reference }]) => [
        linkKey,
        serializeTopikResourceReference(reference),
      ]),
    );
    const { result: rewritten, replaced } = memo.rewriteNavigation(
      resource.spec.content.value,
      { file: sourcePath, allowCompiledAssetReferences: input.allowCompiledAssetReferences },
      hrefs,
      navigationReferenceKey,
    );
    for (const navigationReference of replaced) {
      const replacement = replacements.get(navigationReferenceKey(navigationReference))!;
      references.push({
        resource: key,
        sourcePath,
        ...navigationReference,
        reference: replacement.reference,
        status: replacement.status,
      });
    }
    if (!rewritten.ok) {
      diagnostics.push(...rewritten.diagnostics);
      toFileLines();
      continue;
    }
    toFileLines();
    compiledByKey.set(key, {
      ...resource,
      spec: { ...resource.spec, content: { ...resource.spec.content, value: rewritten.content } },
    } as DocumentResource);
  }
  return {
    resources: input.resources.map(
      (resource) => compiledByKey.get(resourceKey(resource)) ?? resource,
    ),
    diagnostics,
    references,
  };
}

const diagnosticResources = new WeakMap<TopikContentDiagnostic, { type: string; name: string }>();

/**
 * @internal The resource whose content holds the link a diagnostic is about. Several resources can
 * share one file, and a link can be broken in only some of them.
 */
export function linkDiagnosticResource(
  diagnostic: TopikContentDiagnostic,
): { type: string; name: string } | undefined {
  return diagnosticResources.get(diagnostic);
}

function validateFragment(
  hash: string,
  anchors: readonly Pick<TopikAnchor, "id" | "positional">[],
  link: TopikContentLink,
  policy: LinkValidationPolicy,
  diagnostics: TopikContentDiagnostic[],
): CompiledResourceReference["status"] {
  if (!hash) return "verified";
  const id = decodeFragment(hash);
  const anchor = anchors.find((candidate) => candidate.id === id);
  if (!anchor) {
    appendLinkDiagnostic("link-fragment-not-found", link, policy, diagnostics);
    return "invalid";
  }
  // The link works today, but an earlier target with the same title would take its ID.
  if (anchor.positional && policy !== "off")
    diagnostics.push(linkDiagnostic("link-fragment-positional", "warning", link));
  return "verified";
}

function appendLinkDiagnostic(
  id: string,
  link: TopikContentLink,
  policy: LinkValidationPolicy,
  diagnostics: TopikContentDiagnostic[],
): void {
  if (policy !== "off")
    diagnostics.push(linkDiagnostic(id, policy === "error" ? "error" : "warning", link));
}

function admitReferenceTargets(value: unknown): readonly CompileResourceReferenceTarget[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new PublicCompileError("reference-targets-invalid");
  for (const target of value) {
    if (
      target === null ||
      typeof target !== "object" ||
      Array.isArray(target) ||
      (target.type !== "WikiPage" && target.type !== "Guide" && target.type !== "CoursePage") ||
      typeof target.name !== "string" ||
      !isResourceName(target.name) ||
      (target.headings !== undefined &&
        (!Array.isArray(target.headings) ||
          target.headings.some((heading: unknown) => typeof heading !== "string")))
    )
      throw new PublicCompileError("reference-targets-invalid");
  }
  return value;
}

function stripMarkdownExtension(path: string): string {
  return path.replace(/\.(?:mdx?|markdown)$/i, "");
}

function isDocumentResource(resource: SourceResource): resource is DocumentResource {
  return (
    resource.type === "WikiPage" || resource.type === "Guide" || resource.type === "CoursePage"
  );
}

function resourceKey(resource: { type: string; name: string }): string {
  return `${resource.type}/${resource.name}`;
}

function navigationReferenceKey(reference: Pick<TopikContentLink, "kind" | "href">): string {
  // The same href can be a download in a Markdown link and a page destination in a card.
  return `${reference.kind}:${reference.href}`;
}

const NON_PAGE_SCHEME = /^(?:asset|https?|mailto|tel):/i;
const LINK_BASE = "https://topik.local";

function decodeFragment(value: string): string {
  if (!value) return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function linkDiagnostic(
  id: string,
  level: "error" | "warning",
  link: TopikContentLink,
): TopikContentDiagnostic {
  const message = topikLinkDiagnosticMessage(id);
  if (message === undefined) throw new TypeError("Unknown link diagnostic identifier");
  return {
    id,
    type: link.kind,
    level,
    message,
    lines: link.lines,
    // Two links on one line stay distinguishable.
    ...(link.column === undefined ? {} : { column: link.column }),
    ...(link.file ? { file: link.file } : {}),
  };
}
