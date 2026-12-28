import {
  ContentTag,
  isContentTag,
  compileTopikContent,
  type CompileTopikContentOptions,
  type CompileTopikContentFailure,
  type CompileTopikContentResult,
  type RenderableTreeNode,
} from "@topik/content";
import {
  validateTopikAssetReference,
  parseTopikResourceReference,
  validateTopikBrowserHref,
  validateTopikHref,
  validateTopikNavigationHref,
  type TopikContentDiagnostic,
} from "@topik/content";
import * as React from "react";
import {
  previewAssetToken,
  getPreviewAssetToken,
  type PreviewAssetAdapter,
} from "./preview-assets";
import { PreviewMedia } from "./preview-media";
import { ResolvedTopikLinkProvider, type ResolvedTopikLink } from "./context";
import {
  getTopikComponents,
  type TopikAssetResolver,
  type TopikComponentOverrides,
  type TopikLinkResolver,
} from "./components";

export {
  compileTopikContent,
  type CompileTopikContentOptions,
  type CompileTopikContentFailure,
  type CompileTopikContentResult,
  type CompileTopikContentSuccess,
} from "@topik/content";

export interface RenderTrustedTopikTreeOptions {
  components?: TopikComponentOverrides;
  resolveAsset?: TopikAssetResolver;
  previewAssets?: PreviewAssetAdapter;
  resolveLink?: TopikLinkResolver;
  onAssetDiagnostic?: (diagnostic: TopikAssetResolutionDiagnostic) => void;
  onLinkDiagnostic?: (diagnostic: TopikLinkResolutionDiagnostic) => void;
  onNavigationDiagnostic?: (diagnostic: TopikNavigationResolutionDiagnostic) => void;
}

export interface RenderTopikContentOptions extends RenderTrustedTopikTreeOptions {
  onDiagnostic?: (diagnostic: TopikContentDiagnostic) => void;
  invalidContent?: "placeholder";
  invalidContentPlaceholder?: React.ComponentType;
}

export class InvalidTopikContentError extends Error {
  constructor(public readonly result: CompileTopikContentFailure) {
    super("Topik content is unsupported or invalid");
    this.name = "InvalidTopikContentError";
  }
}

export interface TopikAssetResolutionDiagnostic {
  id: "TOPIK_ASSET_REFERENCE_MALFORMED" | "TOPIK_ASSET_REFERENCE_MISSING";
  message: string;
  name?: string;
  slot: "image.src" | "figure.src" | "figure.darkSrc" | "video.src" | "video.poster" | "link.href";
}

export interface TopikNavigationResolutionDiagnostic {
  id: "TOPIK_NAVIGATION_REFERENCE_UNSAFE";
  message: string;
  slot: "card.href";
}

export interface TopikLinkResolutionDiagnostic {
  id: "TOPIK_RESOURCE_REFERENCE_MALFORMED" | "TOPIK_RESOURCE_REFERENCE_UNRESOLVED";
  message: string;
  slot: "link.href" | "card.href";
}

export interface RenderTopikMarkdownOptions
  extends CompileTopikContentOptions, RenderTopikContentOptions {}

export function renderTopikContent(
  result: CompileTopikContentResult,
  options: RenderTopikContentOptions = {},
): React.ReactNode {
  if (!result.ok) {
    for (const diagnostic of result.diagnostics) options.onDiagnostic?.(diagnostic);
    if (options.invalidContent === "placeholder") {
      return renderInvalidTopikContent(options.invalidContentPlaceholder);
    }
    throw new InvalidTopikContentError(result);
  }
  return renderTrustedTopikTree(result.tree, options);
}

/**
 * Render a caller-trusted Topik render tree. The caller owns validation, and this API remains
 * separate from normal source rendering. Link and Asset slots of `Topik*` components are still
 * sanitized, but any other element name renders as that element with every attribute as given,
 * so pass only trees from `compileTopikContent` or an equally strict validator.
 */
export function renderTrustedTopikTree(
  tree: RenderableTreeNode,
  options: RenderTrustedTopikTreeOptions = {},
): React.ReactNode {
  // Question state belongs to its authored meaning, before host URL resolution.
  // Stop at each question: its key also resets nested questions, so serialized
  // subtrees never overlap and the work remains linear in the reader tree.
  const questionKeys: string[] = [];
  function collectQuestionKeys(node: RenderableTreeNode): void {
    if (Array.isArray(node)) node.forEach(collectQuestionKeys);
    else if (isContentTag(node)) {
      if (node.name === "TopikQuestion") questionKeys.push(JSON.stringify(node));
      else node.children.forEach(collectQuestionKeys);
    }
  }
  collectQuestionKeys(tree);
  let questionIndex = 0;
  const resolved = resolveTopikAssetReferences(tree, options.resolveAsset, {
    onDiagnostic: options.onAssetDiagnostic,
    previewAssets: options.previewAssets,
    resolveLink: options.resolveLink,
    onLinkDiagnostic: options.onLinkDiagnostic,
    onNavigationDiagnostic: options.onNavigationDiagnostic,
  });
  const components = getTopikComponents(options.components);
  function render(node: RenderableTreeNode, key = 0, insideQuestion = false): React.ReactNode {
    if (Array.isArray(node))
      return node.map((child, index) => render(child, index, insideQuestion));
    if (!isContentTag(node)) return node;
    const isQuestion = node.name === "TopikQuestion";
    const elementKey =
      isQuestion && !insideQuestion ? `${key}:${questionKeys[questionIndex++]}` : key;
    const children = node.children.map((child, index) =>
      render(child, index, insideQuestion || isQuestion),
    );
    const component = Object.hasOwn(components, node.name)
      ? components[node.name as keyof typeof components]
      : node.name;
    if (Object.values(node.attributes).some((value) => getPreviewAssetToken(value))) {
      return (
        <PreviewMedia
          key={elementKey}
          component={component as import("./components").TopikComponent}
          attributes={node.attributes}
          source={serializeResolvedContent(node)}
        >
          {children}
        </PreviewMedia>
      );
    }
    const element = React.createElement(
      component,
      { ...node.attributes, ...taskMarkerLabel(node), ...questionRole(node), key: elementKey },
      ...children,
    );
    if (!isLinkName(node.name)) return element;
    // Always wrapped, so a resolver that comes or goes does not remount the link.
    return (
      <ResolvedTopikLinkProvider key={elementKey} link={resolvedLinks.get(node)}>
        {element}
      </ResolvedTopikLinkProvider>
    );
  }
  return render(resolved);
}

/**
 * Key resolved content on meaning, not identity: fresh preview tokens for the same Asset and slot
 * serialize equally, while a different Asset anywhere in the subtree changes the result.
 */
function serializeResolvedContent(node: RenderableTreeNode): string {
  return JSON.stringify(node, (_key, value: unknown) => {
    const token = getPreviewAssetToken(value);
    return token ? { previewAsset: token.name, slot: token.slot } : value;
  });
}

/**
 * Mark choices and explanations by their tag, so a question recognizes a custom component in
 * either role without the themed component map's slot wrappers.
 */
function questionRole(node: ContentTag): { __topikRole?: "choice" | "explanation" } {
  if (node.name === "TopikChoice") return { __topikRole: "choice" };
  if (node.name === "TopikExplanation") return { __topikRole: "explanation" };
  return {};
}

/** Task-list markers are read-only checkboxes; name them by their state for assistive technology. */
function taskMarkerLabel(node: ContentTag): { "aria-label"?: string } {
  const { attributes } = node;
  if (
    node.name !== "input" ||
    attributes.type !== "checkbox" ||
    attributes.disabled !== true ||
    Object.hasOwn(attributes, "aria-label") ||
    Object.hasOwn(attributes, "aria-labelledby")
  )
    return {};
  return { "aria-label": attributes.checked === true ? "Completed" : "Not completed" };
}

function renderInvalidTopikContent(Placeholder: React.ComponentType | undefined): React.ReactNode {
  return (
    <div role="alert">
      {Placeholder === undefined ? "Unsupported or invalid Topik content" : <Placeholder />}
    </div>
  );
}

interface ResolveTopikAssetReferencesOptions {
  previewAssets?: PreviewAssetAdapter;
  onDiagnostic?: (diagnostic: TopikAssetResolutionDiagnostic) => void;
  resolveLink?: TopikLinkResolver;
  onLinkDiagnostic?: (diagnostic: TopikLinkResolutionDiagnostic) => void;
  onNavigationDiagnostic?: (diagnostic: TopikNavigationResolutionDiagnostic) => void;
}

/** Links whose destination is resolved. Kept outside the tree, where attributes could forge it. */
const resolvedLinks = new WeakMap<ContentTag, ResolvedTopikLink>();

function isLinkName(name: string): boolean {
  return name === "TopikLink" || name === "TopikCard";
}

/**
 * Resolve and sanitize only schema-declared browser-facing references. The result remembers its
 * resolved links only as the same objects. Render a serialized copy without `resolveLink`, in the
 * options or a provider, or its links resolve again.
 */
export function resolveTopikAssetReferences<T>(
  value: T,
  resolveAsset?: TopikAssetResolver,
  options: ResolveTopikAssetReferencesOptions = {},
): T {
  if (Array.isArray(value)) {
    return value.map((entry) => resolveTopikAssetReferences(entry, resolveAsset, options)) as T;
  }
  if (!isContentTag(value)) return value;

  const attributes = { ...value.attributes };
  // Set when the tree went through this function before; a changed href starts over.
  let link = resolvedLinks.get(value);
  if (link?.href !== attributes.href) link = undefined;
  const slots = renderedReferenceSlots(value.name);
  for (const definition of slots) {
    const { attribute } = definition;
    if (!Object.hasOwn(attributes, attribute)) continue;
    const reference = attributes[attribute];
    // A resolver may return URLs that authors may not write, such as http: ones.
    if (attribute === "href" && link !== undefined && isSafeResolvedLink(reference)) continue;
    if (
      attribute === "href" &&
      typeof reference === "string" &&
      usesReservedScheme(reference, "ref")
    ) {
      const parsed = parseTopikResourceReference(reference);
      let resolved: string | undefined;
      if (parsed !== null) {
        try {
          resolved = options.resolveLink?.(reference);
        } catch {
          resolved = undefined;
        }
      }
      if (parsed === null || !isSafeResolvedLink(resolved)) {
        delete attributes[attribute];
        options.onLinkDiagnostic?.({
          id:
            parsed === null
              ? "TOPIK_RESOURCE_REFERENCE_MALFORMED"
              : "TOPIK_RESOURCE_REFERENCE_UNRESOLVED",
          message:
            parsed === null
              ? "Resource reference is malformed"
              : "Resource reference could not be resolved to a browser URL",
          slot: value.name === "TopikCard" ? "card.href" : "link.href",
        });
      } else {
        attributes[attribute] = resolved;
        link = { href: resolved, destination: resolved };
      }
      continue;
    }
    if (definition.kind === "navigation") {
      if (
        typeof reference !== "string" ||
        usesReservedAssetScheme(reference) ||
        validateTopikBrowserHref(reference).length > 0 ||
        validateTopikNavigationHref(reference).length > 0
      ) {
        delete attributes[attribute];
        options.onNavigationDiagnostic?.({
          id: "TOPIK_NAVIGATION_REFERENCE_UNSAFE",
          message: "Card navigation target is unsafe or invalid",
          slot: definition.slot,
        });
      }
      continue;
    }
    const { slot } = definition;
    if (typeof reference !== "string") {
      delete attributes[attribute];
      malformedReference(options, slot);
      continue;
    }
    if (!usesReservedAssetScheme(reference)) {
      if (!isSafeRenderedReference(reference, slot)) {
        delete attributes[attribute];
        malformedReference(options, slot);
      }
      continue;
    }
    if (!reference.startsWith("asset:")) {
      delete attributes[attribute];
      malformedReference(options, slot);
      continue;
    }
    const validation = validateTopikAssetReference(reference);
    if (!validation.valid || validation.kind !== "asset") {
      delete attributes[attribute];
      malformedReference(options, slot);
      continue;
    }
    const generatedName = validation.name;
    const token = previewAssetToken(options.previewAssets, generatedName, slot);
    if (token) {
      attributes[attribute] = token;
      continue;
    }
    let resolved: string | undefined;
    try {
      resolved = resolveAsset?.(generatedName);
    } catch {
      resolved = undefined;
    }
    if (
      typeof resolved !== "string" ||
      usesReservedAssetScheme(resolved) ||
      !isSafeResolvedAssetReference(resolved)
    ) {
      delete attributes[attribute];
      options.onDiagnostic?.({
        id: "TOPIK_ASSET_REFERENCE_MISSING",
        message: "Asset name could not be resolved",
        name: generatedName,
        slot,
      });
    } else {
      attributes[attribute] = resolved;
      if (slot === "link.href") link = { href: resolved };
    }
  }
  if (
    link === undefined &&
    options.resolveLink &&
    isLinkName(value.name) &&
    typeof attributes.href === "string"
  ) {
    link = resolveOrdinaryLink(attributes.href, options.resolveLink);
    if (link.href === undefined) delete attributes.href;
    else attributes.href = link.href;
  }
  const tag = new ContentTag(
    value.name,
    attributes,
    value.children.map((child) => resolveTopikAssetReferences(child, resolveAsset, options)),
  );
  if (link) resolvedLinks.set(tag, link);
  return tag as T;
}

/** Without an answer from the resolver, an ordinary link keeps its already validated URL. */
function resolveOrdinaryLink(
  destination: string,
  resolveLink: TopikLinkResolver,
): ResolvedTopikLink {
  let resolved: string | undefined;
  try {
    resolved = resolveLink(destination);
  } catch {
    resolved = undefined;
  }
  if (resolved === undefined) resolved = destination;
  return { href: isSafeResolvedLink(resolved) ? resolved : undefined, destination };
}

function isSafeResolvedLink(href: unknown): href is string {
  return (
    typeof href === "string" &&
    !usesReservedAssetScheme(href) &&
    validateTopikBrowserHref(href).length === 0
  );
}

function malformedReference(
  options: ResolveTopikAssetReferencesOptions,
  slot: TopikAssetResolutionDiagnostic["slot"],
): void {
  options.onDiagnostic?.({
    id: "TOPIK_ASSET_REFERENCE_MALFORMED",
    message: "Asset reference has an invalid name or unsafe location",
    slot,
  });
}

function isSafeRenderedReference(
  reference: string,
  slot: TopikAssetResolutionDiagnostic["slot"],
): boolean {
  const validation = validateTopikAssetReference(reference);
  if (validation.valid) return true;
  if (slot !== "link.href") return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/iu.exec(reference)?.[1].toLowerCase();
  if (scheme !== undefined && scheme !== "mailto" && scheme !== "tel") return false;
  return validateTopikBrowserHref(reference).length === 0;
}

function isSafeResolvedAssetReference(reference: string): boolean {
  const validation = validateTopikAssetReference(reference);
  if (validation.valid && validation.kind !== "asset") return true;
  if (reference.startsWith("//") || /^[a-z][a-z0-9+.-]*:/iu.test(reference)) return false;
  return validateTopikHref(reference).length === 0;
}

function usesReservedAssetScheme(value: string): boolean {
  return usesReservedScheme(value, "asset");
}

function usesReservedScheme(value: string, scheme: "asset" | "ref"): boolean {
  let prefix = "";
  for (let index = 0; index < value.length && prefix.length < scheme.length + 1; index++) {
    if (value[index] === "%" && /^[0-9a-f]{2}$/iu.test(value.slice(index + 1, index + 3))) {
      prefix += String.fromCharCode(Number.parseInt(value.slice(index + 1, index + 3), 16));
      index += 2;
      continue;
    }
    if (value[index] === "&") {
      const entity = /^(?:&#0*58;|&#x0*3a;|&colon;)/iu.exec(value.slice(index));
      if (entity !== null) {
        prefix += ":";
        index += entity[0].length - 1;
        continue;
      }
    }
    prefix += value[index];
  }
  return prefix.toLowerCase() === `${scheme}:`;
}

type RenderedReferenceSlot =
  | {
      kind: "asset";
      attribute: string;
      slot: TopikAssetResolutionDiagnostic["slot"];
    }
  | {
      kind: "navigation";
      attribute: "href";
      slot: TopikNavigationResolutionDiagnostic["slot"];
    };

/** Closed registry for every canonical browser-facing URL or Asset attribute. */
function renderedReferenceSlots(name: string): readonly RenderedReferenceSlot[] {
  if (name === "TopikCard") return [{ kind: "navigation", attribute: "href", slot: "card.href" }];
  if (name === "TopikImage") return [{ kind: "asset", attribute: "src", slot: "image.src" }];
  if (name === "TopikFigure") {
    return [
      { kind: "asset", attribute: "src", slot: "figure.src" },
      { kind: "asset", attribute: "darkSrc", slot: "figure.darkSrc" },
    ];
  }
  if (name === "TopikVideo") {
    return [
      { kind: "asset", attribute: "src", slot: "video.src" },
      { kind: "asset", attribute: "poster", slot: "video.poster" },
    ];
  }
  if (name === "TopikLink") {
    return [{ kind: "asset", attribute: "href", slot: "link.href" }];
  }
  return [];
}

export function renderTopikMarkdown(
  content: string,
  options: RenderTopikMarkdownOptions = {},
): React.ReactNode {
  const result = compileTopikContent(content, options);
  return renderTopikContent(result, { ...options, onDiagnostic: undefined });
}
