export type TopikContentDiagnosticLevel = "debug" | "info" | "warning" | "error" | "critical";

export interface TopikContentDiagnostic {
  /** Stable diagnostic identifier. */
  id: string;
  /** Content node type that produced the diagnostic. */
  type: string;
  /** Diagnostic severity. */
  level: TopikContentDiagnosticLevel;
  /** Human-readable diagnostic message. */
  message: string;
  /** One-based source lines associated with the diagnostic, when available. */
  lines: number[];
  /** Optional sanitized source label. Absolute directories and URL secrets are removed. */
  file?: string;
  /** Component name the diagnostic is about, with bounded length. */
  tag?: string;
  /** Attribute name the diagnostic is about, with bounded length; never its value. */
  attribute?: string;
  /**
   * What the component schema accepts where the diagnostic applies: the allowed values of an
   * enum attribute, the required attribute type, or the supported attribute names. Never
   * authored text.
   */
  expected?: readonly string[];
  /** Bounded authored variable path; context values are never included. */
  variable?: string;
  /** Supported code presentation option, with no authored/resolved values. */
  option?: string;
  /** One-based source column when available. */
  column?: number;
}

const TOPIK_LINK_DIAGNOSTIC_MESSAGES: Readonly<Record<string, string>> = {
  "link-asset-invalid": "Asset link target is not a canonical generated name.",
  "link-asset-navigation-unsupported": "Navigation targets cannot use generated Asset names.",
  "link-fragment-not-found": "Link target heading or accordion was not found.",
  "link-fragment-positional":
    "Link target shares its title with another heading or accordion, so its generated ID depends on position; give the heading an explicit {% #id %} or the accordion an explicit id.",
  "link-href-empty": "Link target is required.",
  "link-page-not-found": "Internal link target page was not found.",
  "link-reference-ambiguous":
    "Link target matches more than one page. If it is a path, link to the exact file, or use the page's ref:// reference if several sources read that file.",
  "link-reference-invalid": "Resource link target is not a valid reference.",
  "link-reference-unresolved": "Resource link target requires a browser URL resolver.",
  "link-scheme-unsafe": "Link scheme is unsafe.",
  "link-scheme-unsupported": "Link scheme is unsupported.",
  "link-url-credentials": "Link URL credentials are not supported.",
  "link-url-invalid": "Link target is not a valid URL reference.",
  "link-url-invisible":
    "Link URL contains an invisible or unsupported character; remove it, or percent-encode it after the host.",
  "link-url-protocol-relative": "Protocol-relative link targets are not supported.",
};

const TOPIK_CONTENT_DIAGNOSTIC_MESSAGES: Readonly<Record<string, string>> = {
  ...TOPIK_LINK_DIAGNOSTIC_MESSAGES,
  TOPIK_ASSET_PATH_INVALID: "Local Asset reference is not canonical.",
  TOPIK_ASSET_REFERENCE_MALFORMED: "Asset reference has an invalid generated name.",
  TOPIK_EXTERNAL_REFERENCE_UNSAFE:
    "External URL must be valid, credential-free HTTPS without invisible characters; percent-encode them after the host.",
  "attribute-missing-required": "A required attribute is missing.",
  "attribute-type-invalid": "An attribute has an invalid type.",
  "attribute-undefined": "An attribute is not supported.",
  "attribute-value-invalid": "An attribute has an invalid value.",
  "duplicate-attribute": "An attribute is specified more than once.",
  "guide-left-out":
    "A Markdown file named in capitals is not read as a guide. Rename it in lowercase to make it a guide, or exclude it.",
  "guide-not-regular-file": "Guide entries must be regular files.",
  "guide-outside-compilation-root": "Guide files must resolve within the compilation directory.",
  "heading-id-duplicate": "Explicit heading and accordion IDs must be unique within a document.",
  "missing-closing": "A tag has no matching closing tag.",
  "missing-opening": "A closing tag has no matching opening tag.",
  "node-undefined": "This Markdown construct is not supported, such as raw HTML.",
  "parse-error": "Content could not be parsed.",
  "attribute-syntax-invalid":
    'Tag attributes must be written as name="value", a finite number, or a boolean.',
  "tag-closing-invalid": "A closing tag cannot have attributes or be self-closing.",
  "tag-name-invalid": "A tag requires a lowercase component name.",
  "tag-placement-invalid":
    "Block tags must be on their own lines; inline tags must appear within text.",
  "tag-selfclosing-has-children": "A self-closing tag cannot contain children.",
  "tag-undefined": "A tag is not supported.",
  "tag-unterminated": "A tag is missing its closing %} delimiter.",
  "topik-accordion-children": "An accordion may contain only block content.",
  "topik-accordion-id":
    "An accordion ID may contain only letters, digits, '_', '.', ':' and '-', like an explicit heading ID.",
  "topik-badge-children": "A badge requires inline content.",
  "topik-callout-children": "A callout may contain only block content.",
  "topik-card-children": "A card may contain only block content.",
  "topik-choice-children": "A choice may contain only block content.",
  "topik-code-group-children": "A code group contains an unsupported child.",
  "topik-code-group-requires-code-tab": "A code group requires at least one code tab.",
  "topik-code-group-parent-required":
    "A component must be nested inside its required parent, such as a code tab inside a code group.",
  "topik-tabs-parent-required":
    "A component must be nested inside its required parent, such as a tab inside tabs.",
  "topik-steps-parent-required":
    "A component must be nested inside its required parent, such as a step inside steps.",
  "topik-code-tab-children": "A code tab may contain only fenced code blocks.",
  "topik-code-tab-requires-fence": "A code tab requires a fenced code block.",
  // Custom components can declare a numeric `count` too, so the wording names no component.
  "topik-count-range": "A count is outside the range its component supports.",
  "topik-config-invalid": "Content configuration is invalid.",
  "topik-content-limit": "Content exceeds the supported complexity limits.",
  "topik-node-invalid": "A Markdown node cannot be represented without changing its meaning.",
  "topik-reference-missing": "A reference has no definition in its conditional scope.",
  "topik-reference-label": "A reference identifier has no faithful Markdown label.",
  "topik-write-failed": "Content could not be written without changing its meaning.",
  "topik-extension-failed": "Content extension validation failed.",
  "topik-explanation-children": "An explanation may contain only block content.",
  "topik-footnote-placement":
    "Write footnote definitions at the top level of the document, and footnote references outside links and quiz explanations.",
  "topik-footnote-duplicate":
    "A footnote label is defined more than once; give each footnote its own label.",
  "topik-footnote-missing": "A footnote reference has no definition with the same label.",
  "topik-footnote-unreferenced":
    "A footnote definition is never referenced; reference it or remove it.",
  "topik-footnote-nested": "A footnote definition cannot contain footnote references.",
  "topik-footnote-content":
    "A footnote definition cannot contain headings, link definitions or conditionals; make the reference conditional instead.",
  "topik-heading-id-reserved":
    "Explicit heading and accordion IDs cannot start with fn: or fnref:, which footnote anchors use.",
  "topik-figure-children": "A figure cannot contain children; use its alt and caption attributes.",
  "topik-math-children": "Block math cannot contain children; use its content attribute.",
  "topik-math-inline-children": "Inline math cannot contain children; use its content attribute.",
  "topik-mark-nesting":
    "Emphasis and strong marks allow at most two levels each; strikethrough cannot be nested.",
  "topik-question-choice-count": "A question requires at least two choices.",
  "topik-question-children": "A question contains an unsupported child.",
  "topik-question-explanation-placement":
    "A question allows one explanation, written after its choices.",
  "topik-question-correct-choice-required":
    "A multiple-choice question requires at least one correct choice.",
  "topik-question-parent-required":
    "A component must be nested inside its required parent, such as a choice inside a question.",
  "topik-question-single-correct-choice":
    "A single-choice question requires exactly one correct choice.",
  "topik-quiz-children": "A quiz contains an unsupported child.",
  "topik-quiz-requires-question": "A quiz requires at least one question.",
  "topik-step-children": "A step may contain only block content.",
  "topik-steps-children": "Steps contain an unsupported child.",
  "topik-steps-requires-step": "Steps require at least one step.",
  "topik-tab-children": "A tab may contain only block content.",
  "topik-tabs-children": "Tabs contain an unsupported child.",
  "topik-tabs-requires-tab": "Tabs require at least one tab.",
  "topik-transform-failed": "Content transformation failed.",
  "topik-empty-paragraph": "Empty paragraphs cannot be written as Markdown.",
  "topik-frontmatter-placement": "Frontmatter must be the first node in the document.",
  "topik-variable-path": "Variable paths must use supported property names.",
  "topik-variable-placement": "Variables must appear in inline content.",
  "topik-variable-missing": "A variable is not defined.",
  "topik-variable-type":
    "Variables require data values; inserted text requires strings, finite numbers, booleans, or null.",
  "topik-variable-control": "A variable value contains an unsupported control character.",
  "topik-expression-type": "Conditional comparisons require scalar values.",
  "topik-else-placement": "An else tag must appear once, directly inside an if block.",
  "topik-else-syntax": "Write an alternative branch as {% else /%}.",
  "topik-heading-id-placement": "An explicit heading ID must be at the end of a heading.",
  "topik-template-syntax": "Text templates require valid variable tokens or escaped openers.",
  "topik-template-location": "Text templates are not supported in this attribute.",
  "topik-code-template-structure":
    "A code template requires exactly one closed fenced code block in the same content scope.",
  "topik-code-template-language": "Code templates require a language that displays plain text.",
  "topik-code-presentation-scope":
    "A presentation requires one code or code-template child; remove nested or extra blocks.",
  "topik-code-presentation-metadata":
    'Use fence attributes such as filename="client.ts", lines and highlight="1,3-5"; quote values containing spaces.',
  "topik-code-presentation-option":
    "Use supported presentation options with valid labels, booleans and integer bounds.",
  "topik-code-presentation-lines":
    "Select physical rows using positive numbers or closed ranges, separated by commas without spaces.",
  "topik-code-presentation-line-bounds":
    "Keep line selections within the physical payload rows; startLine changes labels only.",
  "topik-code-presentation-diff-conflict": "Choose disjoint added and removed row selections.",
  "topik-code-presentation-language":
    "Use presentation attributes with text code languages rather than interpreted Mermaid diagrams.",
  "topik-template-variable-missing": "A template variable is not defined.",
  "topik-template-variable-type":
    "Template variables require strings, finite numbers, booleans, or null.",
  "topik-template-control": "Template text contains an unsupported control character.",
  "topik-expression-invalid": "The conditional expression is not supported.",
  "topik-conditional-placement": "Conditions must appear in ordinary block content.",
  "topik-conditional-branches": "A condition requires one branch and at most one alternative.",
  "topik-conditional-children": "Conditional branches must contain block content.",
  "topik-tag-children": "The component requires a different opening or closing form.",
  "topik-tag-placement": "The component cannot appear in this location.",
  "topik-columns-children": "Columns may contain only cards and columns.",
  "topik-columns-requires-card": "Columns require at least one card or column.",
  "topik-columns-parent-required":
    "A component must be nested inside its required parent, such as a column inside columns.",
  "topik-quiz-parent-required":
    "A component must be nested inside its required parent, such as a question inside a quiz.",
  "topik-kbd-children": "A keyboard key requires inline content, such as the key name.",
  "topik-underline-children": "Underline requires inline content.",
  "topik-u-children": "Underline requires inline content.",
  "topik-video-children": "A video cannot contain children; use its title and caption attributes.",
  "topik-video-title": "A video requires a title that is not blank.",
  "topik-video-youtube": "A video plays files; use the youtube component for a YouTube video.",
  "topik-youtube-children": "A YouTube video cannot contain children; use its title and caption.",
  "topik-youtube-src":
    "A youtube source must be a YouTube video URL, such as youtu.be/… or youtube.com/watch?v=….",
  "topik-youtube-title": "A YouTube video requires a title that is not blank.",
};

const DIAGNOSTIC_URL_BASE = new URL("https://topik.invalid/");
const EXPLICIT_URL_SCHEME = /^[a-z][a-z0-9+.-]*:/iu;
const WINDOWS_DRIVE_PREFIX = /^[a-z]:/iu;

/** Fixed public wording for link diagnostics; authored targets are never accepted as input. */
export function topikLinkDiagnosticMessage(id: string): string | undefined {
  return Object.hasOwn(TOPIK_LINK_DIAGNOSTIC_MESSAGES, id)
    ? TOPIK_LINK_DIAGNOSTIC_MESSAGES[id]
    : undefined;
}

/** Custom component schema rules derive IDs from names; give each rule family fixed wording. */
function componentDiagnosticMessage(id: string): string {
  if (/^topik-[a-z0-9-]+$/.test(id)) {
    if (id.endsWith("-children")) return "A component contains unsupported children.";
    if (id.endsWith("-range")) return "A numeric attribute is outside its supported range.";
    if (id.endsWith("-parent-required"))
      return "A component must be nested inside its required parent component.";
    if (id.includes("-requires-")) return "A component is missing a required child.";
  }
  return "Content validation failed.";
}

/** Component and attribute names follow the tag grammar; anything else is dropped. */
const DIAGNOSTIC_NAME = /^[a-z][A-Za-z0-9-]{0,63}$/;
const DIAGNOSTIC_ID = /^(?:[a-z][a-z0-9-]{0,255}|[A-Z][A-Z0-9_]{0,63})$/;
const DIAGNOSTIC_TYPE = /^[A-Za-z][A-Za-z0-9_-]{0,63}(?:\.[A-Za-z][A-Za-z0-9_-]{0,63})?$/;
const UNSAFE_DIAGNOSTIC_IDS = new Set(["__proto__", "prototype", "constructor"]);
const DIAGNOSTIC_LEVELS = new Set<TopikContentDiagnosticLevel>([
  "debug",
  "info",
  "warning",
  "error",
  "critical",
]);
const DIAGNOSTIC_POSITION_LIMIT = 1_000_000;
const DIAGNOSTIC_LINES_LIMIT = 32;
const FALLBACK_DIAGNOSTIC_ID = "topik-validation-failed";
const DIAGNOSTIC_EXPECTED_VALUE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const DIAGNOSTIC_EXPECTED_LIMIT = 32;
const ATTRIBUTE_DIAGNOSTIC_IDS = new Set([
  "attribute-missing-required",
  "attribute-type-invalid",
  "attribute-undefined",
  "attribute-value-invalid",
  "topik-accordion-id",
  "topik-video-youtube",
  "topik-video-title",
  "topik-youtube-src",
  "topik-youtube-title",
]);
const TAG_DIAGNOSTIC_IDS = new Set([
  ...ATTRIBUTE_DIAGNOSTIC_IDS,
  "tag-placement-invalid",
  "tag-undefined",
  "topik-tag-children",
  "topik-tag-placement",
]);
const EXPECTED_DIAGNOSTIC_IDS = new Set([
  "attribute-type-invalid",
  "attribute-undefined",
  "attribute-value-invalid",
]);

function isRangeDiagnostic(id: string): boolean {
  return /^topik-[a-z0-9-]+-range$/.test(id);
}

function safeId(id: unknown): string {
  return typeof id === "string" && DIAGNOSTIC_ID.test(id) && !UNSAFE_DIAGNOSTIC_IDS.has(id)
    ? id
    : FALLBACK_DIAGNOSTIC_ID;
}

function safeType(type: unknown): string {
  return typeof type === "string" && DIAGNOSTIC_TYPE.test(type) ? type : "document";
}

function safeLevel(level: unknown): TopikContentDiagnosticLevel {
  return typeof level === "string" && DIAGNOSTIC_LEVELS.has(level as TopikContentDiagnosticLevel)
    ? (level as TopikContentDiagnosticLevel)
    : "error";
}

function safeLines(lines: unknown): number[] {
  if (!Array.isArray(lines)) return [];
  const result: number[] = [];
  for (const line of lines) {
    if (
      typeof line === "number" &&
      Number.isSafeInteger(line) &&
      line > 0 &&
      line <= DIAGNOSTIC_POSITION_LIMIT
    ) {
      result.push(line);
      if (result.length >= DIAGNOSTIC_LINES_LIMIT) break;
    }
  }
  return result;
}

function safeExpected(expected: unknown): readonly string[] | undefined {
  if (
    !Array.isArray(expected) ||
    expected.length === 0 ||
    expected.length > DIAGNOSTIC_EXPECTED_LIMIT
  )
    return undefined;
  return expected.every(
    (value): value is string => typeof value === "string" && DIAGNOSTIC_EXPECTED_VALUE.test(value),
  )
    ? [...expected]
    : undefined;
}

/** Re-apply fixed public messages and safe file labels when diagnostics cross package layers. */
export function sanitizeTopikContentDiagnostic(
  diagnostic: TopikContentDiagnostic,
): TopikContentDiagnostic {
  const id = safeId(diagnostic.id);
  const type = safeType(diagnostic.type);
  const level = safeLevel(diagnostic.level);
  const lines = safeLines(diagnostic.lines);
  const message = Object.hasOwn(TOPIK_CONTENT_DIAGNOSTIC_MESSAGES, id)
    ? TOPIK_CONTENT_DIAGNOSTIC_MESSAGES[id]
    : componentDiagnosticMessage(id);
  const file =
    typeof diagnostic.file === "string" ? sanitizeTopikDiagnosticFile(diagnostic.file) : undefined;
  const { attribute, variable, option, column, tag, expected } = diagnostic;
  const range = isRangeDiagnostic(id);
  const safeExpectedValues = EXPECTED_DIAGNOSTIC_IDS.has(id) ? safeExpected(expected) : undefined;
  // Template and body-variable diagnostics may carry bounded authored context.
  const template = id.startsWith("topik-template-") || id.startsWith("topik-variable-");
  return {
    id,
    type,
    level,
    lines,
    message,
    ...(id.startsWith("topik-code-presentation-") &&
    typeof option === "string" &&
    [
      "filename",
      "title",
      "lineNumbers",
      "startLine",
      "highlight",
      "focus",
      "collapse",
      "wrap",
      "added",
      "removed",
    ].includes(option)
      ? { option }
      : {}),
    ...(typeof column === "number" &&
    Number.isSafeInteger(column) &&
    column > 0 &&
    column <= DIAGNOSTIC_POSITION_LIMIT
      ? { column }
      : {}),
    ...(file === undefined ? {} : { file }),
    ...((TAG_DIAGNOSTIC_IDS.has(id) || range) &&
    typeof tag === "string" &&
    DIAGNOSTIC_NAME.test(tag)
      ? { tag }
      : {}),
    ...(template && typeof attribute === "string" && ["title", "alt", "caption"].includes(attribute)
      ? { attribute }
      : {}),
    ...((ATTRIBUTE_DIAGNOSTIC_IDS.has(id) || range) &&
    typeof attribute === "string" &&
    DIAGNOSTIC_NAME.test(attribute)
      ? { attribute }
      : {}),
    ...(safeExpectedValues === undefined ? {} : { expected: safeExpectedValues }),
    ...(template &&
    typeof variable === "string" &&
    variable.length <= 256 &&
    /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(variable)
      ? { variable }
      : {}),
  };
}

/** Convert an untrusted diagnostic location to a browser-compatible safe label. */
export function sanitizeTopikDiagnosticFile(file: string | undefined): string | undefined {
  if (file === undefined) return undefined;
  if (hasAmbiguousDiagnosticCharacter(file) || hasHtmlCharacterReference(file)) return "content";

  if (WINDOWS_DRIVE_PREFIX.test(file) || file.startsWith("\\")) {
    return safeDiagnosticBasename(file);
  }

  // In a local path, a separator after `?` or `#` means that a directory name contains the
  // character. Stripping there would show part of that name instead of the file. A `file:` or
  // `//` form can also be a URL with a slash in its query; it is refused too.
  if (/^(?:\/|file:)[^?#]*[?#].*[\\/]/iu.test(file)) return "content";

  // Only URLs and absolute paths carry a query or fragment to strip. In a relative path, `?`
  // and `#` are part of a file or directory name: stripping there names a different file.
  if (
    EXPLICIT_URL_SCHEME.test(file) ||
    file.startsWith("//") ||
    (file.startsWith("/") && (file.includes("?") || file.includes("#")))
  ) {
    try {
      const url = new URL(file, DIAGNOSTIC_URL_BASE);
      return url.pathname.startsWith("/") ? safeDiagnosticBasename(url.pathname) : "content";
    } catch {
      return "content";
    }
  }

  if (file.startsWith("/")) return safeDiagnosticBasename(file);
  return isSafeRelativeDiagnosticLabel(file) ? file : "content";
}

/**
 * Characters that can hide or disguise what a label says: control, format (bidi, zero-width),
 * private-use and unassigned code points, other characters that display as nothing (such as
 * U+034F), whitespace other than a plain space, and percent-escapes, which can carry an
 * encoded URL.
 */
function hasAmbiguousDiagnosticCharacter(value: string): boolean {
  return (
    /[\p{C}\p{Default_Ignorable_Code_Point}]/u.test(value) ||
    /[\p{Separator}\p{White_Space}]/u.test(value.replaceAll(" ", "")) ||
    /%[0-9a-f]{2}/iu.test(value)
  );
}

/** HTML character references such as `&#47;`; core refuses them in compile locations too. */
function hasHtmlCharacterReference(value: string): boolean {
  return /&(?:#(?:x[0-9a-f]*|[0-9]*)|[a-z][a-z0-9]*);?/iu.test(value);
}

function safeDiagnosticBasename(file: string): string {
  const basename = file.replaceAll("\\", "/").split("/").at(-1);
  const label = basename?.split(/[?#]/u, 1)[0];
  // A URL's path is percent-encoded, so `lesson one.md` arrives as `lesson%20one.md`; the label
  // follows the same character rule as the input it came from.
  return label !== undefined &&
    !hasAmbiguousDiagnosticCharacter(label) &&
    isSafeRelativeDiagnosticLabel(label)
    ? label
    : "content";
}

/**
 * A relative path shown as written: any printable name, so authors see the file they wrote,
 * including spaces and non-ASCII letters. Not a URL or drive (no `:`), no empty, `.` or `..`
 * segment, and no segment that starts or ends with a space.
 */
function isSafeRelativeDiagnosticLabel(value: string): boolean {
  if (value.length === 0 || value.length > 1024 || value.includes(":")) return false;
  return value
    .split(/[\\/]/u)
    .every(
      (segment) =>
        segment.length > 0 && segment !== "." && segment !== ".." && segment.trim() === segment,
    );
}
