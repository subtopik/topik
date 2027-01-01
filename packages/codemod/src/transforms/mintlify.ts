import { components, validateTopikContent } from "@topik/content";
import { fromMarkdown, type Extension, type Handle } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { frontmatter } from "micromark-extension-frontmatter";
// Build-time reuse keeps the content grammar and admission budgets aligned.
// The codemod bundle includes these internals; published consumers need no src.
import {
  assertSourceLimit,
  assertTreeLimits,
  CONTENT_LIMITS,
  ContentLimitError,
} from "../../../content/src/limits.js";
import { parserLimitSyntax } from "../../../content/src/parser-limits.js";
import { gfmFromMarkdown, gfmSyntax } from "../../../content/src/gfm.js";
import { headingIdSyntax } from "../../../content/src/heading-ids.js";
import { tagDeclarations, tagOptions } from "../../../content/src/tag-options.js";
import { tagSyntax } from "../../../remark-tags/src/syntax.js";
import { frontmatterEnd } from "./frontmatter";
import { jsxBoundarySyntax } from "./jsx-boundaries";

export interface TransformWarning {
  line: number;
  column: number;
  message: string;
}

export interface TransformResult {
  content: string;
  warnings: TransformWarning[];
  changed: boolean;
}

const CALLOUT_VARIANTS = new Map([
  ["Note", "info"],
  ["Info", "info"],
  ["Tip", "tip"],
  ["Check", "tip"],
  ["Warning", "warning"],
  ["Danger", "danger"],
]);

const BLOCK_TAGS = new Map([
  ["Tabs", "tabs"],
  ["Tab", "tab"],
  ["Steps", "steps"],
  ["Step", "step"],
  ["Card", "card"],
  // Both Mintlify grids become Topik columns: cards and columns are its cells.
  ["CardGroup", "columns"],
  ["Columns", "columns"],
  ["Column", "column"],
  ["Accordion", "accordion"],
  ["CodeGroup", "codeGroup"],
  ["CodeTab", "codeTab"],
]);

/** Children of <Columns> that are already Topik cells. */
const CELL_TAGS = new Set(["Card", "Column"]);
const UNSUPPORTED_TAGS = new Set([
  "Frame",
  "Image",
  "AccordionGroup",
  "Expandable",
  "Snippet",
  "Update",
  "Tooltip",
  "Icon",
]);

// Every convertible component maps to a block in the target registry.
const BLOCK_COMPONENT_NAMES = new Set([...CALLOUT_VARIANTS.keys(), ...BLOCK_TAGS.keys()]);

// Mintlify attribute names that Topik spells differently, per source component.
const ATTRIBUTE_ALIASES = new Map<string, Record<string, string>>([
  ["CardGroup", { cols: "count" }],
  ["Columns", { cols: "count" }],
  ["Accordion", { defaultOpen: "open" }],
]);

// Presentational Mintlify attributes without a Topik equivalent: dropped with a warning.
const DROPPABLE_ATTRIBUTES = new Map([
  ["Step", new Set(["icon"])],
  ["Tab", new Set(["icon"])],
  ["Accordion", new Set(["icon"])],
]);

const TAG_NAME_RE = /[A-Z][A-Za-z0-9]*/y;
// Quoted values, braced expressions, or a bare boolean shorthand name. Sticky: a search would try
// a long name, or an unclosed brace, again from each of its characters.
const ATTR_RE = /([A-Za-z_][A-Za-z0-9_-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\{[^}]*\}))|(?=\s|$))/y;
const SPACE_RE = /\s*/y;
const NUMBER_LITERAL_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u;
const LINE_END_RE = /\r\n|\r|\n/gu;
// Fence metadata words Mintlify reads as display options, not as a title. These are all the
// flags in https://www.mintlify.com/docs/create/code; its other options take a value.
const FENCE_OPTION_WORDS = new Set(["lines", "wrap", "expandable", "nocopy", "inline", "twoslash"]);

export interface TransformOptions {
  /** Treat the source as MDX: refuse MDX-only ESM and expressions Topik would render as prose. */
  mdx?: boolean;
}

type SourceTree = ReturnType<typeof fromMarkdown>;

export function transformMintlify(source: string, options: TransformOptions = {}): TransformResult {
  const warnings: TransformWarning[] = [];
  // Micromark drops exactly one initial BOM before assigning offsets. Align
  // budget lookups with those offsets, then restore original-source ranges.
  const bomLength = source.startsWith("\uFEFF") ? 1 : 0;
  const bodyStart = frontmatterEnd(source);
  const kept = (): TransformResult => ({ content: source, warnings, changed: false });
  let mdxTree: SourceTree;
  try {
    // MDX has no indented code: read component bodies the way Mintlify does.
    mdxTree = parseSource(source, bomLength, true);
  } catch (error) {
    if (!(error instanceof ContentLimitError)) throw error;
    warn(warnings, source, 0, `${error.message}; source kept`);
    return kept();
  }
  if (options.mdx) {
    // A page can have thousands of these, so find their lines without rereading the source.
    const lines = lineStarts(source);
    for (const { offset, message } of findMdxOnlySyntax(source, mdxTree, bomLength, bodyStart)) {
      const line = lineIndex(lines, offset);
      warnings.push({ line: line + 1, column: offset - lines[line] + 1, message });
    }
    if (warnings.length > 0) return kept();
  }

  const dedent = dedentBodies(source, mdxTree, bomLength, bodyStart);
  if ("warning" in dedent) {
    warn(warnings, source, dedent.warning.offset, dedent.warning.message);
    return kept();
  }
  // Dedenting removes leading whitespace only, so lines stay aligned with the
  // source; columns are shifted back by each line's stripped width.
  const text = dedent.source;
  const toSource = (warning: TransformWarning): TransformWarning => ({
    ...warning,
    column: warning.column + (dedent.strips[warning.line - 1] ?? 0),
  });
  let tree: SourceTree;
  try {
    // Markdown (Topik) semantics, after dedenting, decide what is literal code.
    tree = parseSource(text, bomLength, false);
  } catch (error) {
    if (!(error instanceof ContentLimitError)) throw error;
    warn(warnings, source, 0, `${error.message}; source kept`);
    return kept();
  }
  const result = convert(text, tree, bomLength, bodyStart, dedent.bodyLines, options.mdx ?? false);
  warnings.push(...result.warnings.map(toSource));
  if (!result.changed || warnings.length > 0) return kept();
  // Notes describe an otherwise complete conversion, such as a dropped icon.
  return { content: result.content, warnings: result.notes.map(toSource), changed: true };
}

function parseSource(source: string, bomLength: number, mdx: boolean): SourceTree {
  assertSourceLimit(source);
  const tree = fromMarkdown(source, {
    // JSX wrappers must not become opaque HTML blocks: their Markdown children
    // can contain fenced or inline code whose original source ranges we retain.
    // Keep inline HTML tokenization so quoted attribute backticks stay in tags.
    extensions: [
      // Enabled without a closing fence, it would stop lists, quotes and footnotes from opening.
      ...(frontmatterEnd(source) > 0 ? [frontmatter()] : []),
      ...gfmSyntax(),
      tagSyntax(tagDeclarations(components), tagOptions(components)),
      headingIdSyntax(),
      jsxBoundarySyntax(BLOCK_COMPONENT_NAMES),
      { disable: { null: mdx ? ["htmlFlow", "codeIndented"] : ["htmlFlow"] } },
      parserLimitSyntax(source.slice(bomLength)),
    ],
    mdastExtensions: [
      {
        transforms: [
          (root) => {
            assertTreeLimits(root);
            return root;
          },
        ],
      },
      ...gfmFromMarkdown(),
      frontmatterFromMarkdown(),
      protectedMarkersFromMarkdown(),
      imageLabelsFromMarkdown(),
    ],
  });
  assertTreeLimits(tree);
  return tree;
}

function convert(
  source: string,
  tree: SourceTree,
  bomLength: number,
  bodyStart: number,
  bodyLines: ReadonlySet<number>,
  mdx: boolean,
): TransformResult & { notes: TransformWarning[] } {
  const warnings: TransformWarning[] = [];
  const notes: TransformWarning[] = [];
  const kept = () => ({ content: source, warnings, notes: [], changed: false });
  const protectedRanges = collectProtectedRanges(tree, bomLength);
  const containerRanges = collectContainerRanges(tree, bomLength, [
    "list",
    "blockquote",
    "footnoteDefinition",
  ]);
  const lines = lineStarts(source);
  const inlineTags = findInlineTags(source, tree, bomLength, bodyStart, protectedRanges);
  const fences = collectFences(source, tree, bomLength);
  const fallbackEol = /\r\n|\r|\n/u.exec(source)?.[0] ?? "\n";
  // Split lines keep the terminator style of the source line they came from.
  const eolAt = (offset: number): string => {
    return nextLineEnd(source, offset)?.[0] ?? fallbackEol;
  };
  // One-based source line for each one-based output line, for diagnostics.
  const outputLines: number[] = [];
  // Output is kept as finished lines and the line being written, so that checking the current line
  // for each tag does not read everything written before it.
  const finished: string[] = [];
  let finishedLength = 0;
  let currentLine = "";
  const emit = (value: string, at: number, copied: boolean): void => {
    if (outputLines.length === 0) outputLines.push(lineIndex(lines, at) + 1);
    for (const end of value.matchAll(LINE_END_RE))
      outputLines.push(lineIndex(lines, copied ? at + end.index + end[0].length : at) + 1);
    const lineStart = Math.max(value.lastIndexOf("\n"), value.lastIndexOf("\r")) + 1;
    if (lineStart === 0) currentLine += value;
    else {
      finished.push(currentLine, value.slice(0, lineStart));
      finishedLength += currentLine.length + lineStart;
      currentLine = value.slice(lineStart);
    }
  };
  const copy = (start: number, end: number): void => emit(source.slice(start, end), start, true);
  // Tags start their own lines: drop whitespace-only indentation before them.
  const startLine = (at: number): void => {
    // An initial BOM is not line content; keep it before the tag.
    const mark = finishedLength === 0 && currentLine.startsWith("\uFEFF") ? 1 : 0;
    if (!/[^ \t]/u.test(currentLine.slice(mark))) currentLine = currentLine.slice(0, mark);
    else emit(eolAt(at), at, false);
  };
  // Mintlify code groups hold titled fences; Topik wraps each in a code tab.
  // Returns false when the body is not only fences, leaving it to validation.
  const emitCodeGroup = (open: FoundTag, close: FoundTag): boolean => {
    const inner = fences.filter((fence) => fence.start >= open.end && fence.end <= close.start);
    if (inner.length === 0) return false;
    let gap = open.end;
    for (const fence of inner) {
      if (/\S/u.test(source.slice(gap, fence.start))) return false;
      gap = fence.end;
    }
    if (/\S/u.test(source.slice(gap, close.start))) return false;
    const tabs: Array<{ fence: Fence; title: string; header: string }> = [];
    for (const fence of inner) {
      const header = /^(`{3,}|~{3,})[ \t]*(\S*)[ \t]*(.*?)[ \t]*$/u.exec(
        source.slice(fence.start, fence.infoEnd),
      );
      const title = header?.[3] ?? "";
      let problem: string | undefined;
      if (lines[lineIndex(lines, fence.start)] !== fence.start)
        problem = "Indented code block inside <CodeGroup> cannot be converted safely";
      else if (!header?.[2] || !title)
        problem = "Code block inside <CodeGroup> has no title after its language";
      else if (
        /[{}=\\&<>"'`\p{Cc}]/u.test(title) ||
        title.split(/[ \t]+/u).some((word) => FENCE_OPTION_WORDS.has(word))
      )
        problem = "Code block options inside <CodeGroup> cannot be converted safely";
      if (problem) warn(warnings, source, fence.start, `${problem}; source kept`);
      else tabs.push({ fence, title, header: `${header![1]}${header![2]}` });
    }
    parseAttrs(open, "codeGroup", source, warnings, notes);
    if (warnings.length > 0) return true;
    startLine(open.start);
    emit("{% codeGroup %}", open.start, false);
    for (const { fence, title, header } of tabs) {
      emit(eolAt(fence.start), fence.start, false);
      emit(`{% codeTab title=${JSON.stringify(title)} %}`, fence.start, false);
      emit(eolAt(fence.start), fence.start, false);
      // The title moves to the tab; the fence keeps only its language.
      emit(header, fence.start, false);
      copy(fence.infoEnd, fence.end);
      emit(eolAt(fence.end), fence.end, false);
      emit("{% /codeTab %}", fence.end, false);
    }
    emit(eolAt(close.start), close.start, false);
    emit("{% /codeGroup %}", close.start, false);
    return true;
  };

  copy(0, bodyStart);
  let cursor = bodyStart;
  let changed = false;
  let firstTag = 0;
  const openTags: FoundTag[] = [];
  // Reported after indented code, which often causes a mismatch after dedenting.
  let nesting: { offset: number; message: string } | undefined;
  // Mintlify lays out each direct child of <Columns> and <CardGroup> as a cell. Topik's cells are
  // cards and columns, so other content between them is wrapped in a column.
  const wrapped = new Set<FoundTag>();
  const noted = new Set<FoundTag>();
  const columnsTop = (): FoundTag | undefined => {
    const top = openTags.at(-1);
    return top?.name === "Columns" || top?.name === "CardGroup" ? top : undefined;
  };
  const openWrap = (columns: FoundTag, at: number): void => {
    if (wrapped.has(columns)) return;
    wrapped.add(columns);
    if (!noted.has(columns)) {
      noted.add(columns);
      warn(
        notes,
        source,
        at,
        `Content between the cards of <${columns.name}> is wrapped in a column; Mintlify gives each element its own cell`,
      );
    }
    startLine(at);
    emit("{% column %}", at, false);
    emit(eolAt(at), at, false);
  };
  const closeWrap = (columns: FoundTag, at: number): void => {
    if (!wrapped.delete(columns)) return;
    startLine(at);
    emit("{% /column %}", at, false);
    emit(eolAt(at), at, false);
  };
  // Text that shares a paragraph with a tag moves to lines of its own: where it is and lands.
  const paragraphs = collectParagraphs(tree, bomLength);
  const moved: Array<{ start: number; from: number; to: number }> = [];
  const copyBetweenTags = (start: number, end: number): void => {
    const columns = columnsTop();
    // Markdown's own blanks only: a paragraph can start with a no-break space.
    const first = source.slice(start, end).search(/[^ \t\r\n]/u);
    if (first < 0) return copy(start, end);
    const besideTag = start > bodyStart && !/[\r\n]/u.test(source.slice(start, start + first));
    if (columns && !wrapped.has(columns)) {
      copy(start, start + first);
      openWrap(columns, start + first);
      start += first;
    }
    const shift = finishedLength + currentLine.length - start;
    const track = (from: number, to: number): void => {
      while (from < to && " \t\r\n".includes(source[from])) from++;
      while (to > from && " \t\r\n".includes(source[to - 1])) to--;
      if (from < to && moved.at(-1)?.start !== from)
        moved.push({ start: from, from: from + shift, to: to + shift });
    };
    const before = paragraphs[firstRangeAfter(paragraphs, start)];
    if (before && before.start < start) track(start, Math.min(end, before.end));
    // Markdown can read the end of a multi-line tag as something other than paragraph text.
    else if (besideTag) track(start, Math.min(end, nextLineEnd(source, start)?.index ?? end));
    const after = paragraphs[firstRangeAfter(paragraphs, end)];
    if (after && after.start < end) track(Math.max(start, after.start), end);
    copy(start, end);
  };

  while (cursor < source.length) {
    const next = findNextTag(source, cursor, protectedRanges);
    if (next == null) {
      copyBetweenTags(cursor, source.length);
      break;
    }
    if (next.kind === "unclosed") {
      warn(warnings, source, next.start, unterminatedMessage(source, next));
      return kept();
    }

    copyBetweenTags(cursor, next.start);
    if (UNSUPPORTED_TAGS.has(next.name)) {
      warn(warnings, source, next.start, `<${next.name}> has no equivalent Topik component`);
      copy(next.start, next.end);
      cursor = next.end;
      continue;
    }

    const container = containerRanges[firstRangeAfter(containerRanges, next.start)];
    if (container && next.start >= container.start) {
      warn(
        warnings,
        source,
        next.start,
        "JSX inside a Markdown list, blockquote or footnote cannot be converted safely; source kept",
      );
      return kept();
    }

    const inline = inlineTags.get(next.start);
    if (inline !== undefined) {
      warn(
        warnings,
        source,
        next.start,
        `JSX inside ${inline} cannot be converted to a block component safely; source kept`,
      );
      return kept();
    }

    const columns = columnsTop();
    if (columns) {
      if (next.kind === "close" ? next.name === columns.name : CELL_TAGS.has(next.name))
        closeWrap(columns, next.start);
      else if (next.kind !== "close") openWrap(columns, next.start);
    }

    if (next.kind === "close") {
      const open = openTags.pop();
      if (open?.name !== next.name)
        nesting ??= {
          offset: next.start,
          message: open
            ? `Closing </${next.name}> does not match <${open.name}>; source kept`
            : `Closing </${next.name}> has no matching opening tag; source kept`,
        };
    }

    if (!changed) firstTag = next.start;
    changed = true;
    let end = next.end;
    const name = CALLOUT_VARIANTS.has(next.name) ? "callout" : BLOCK_TAGS.get(next.name)!;
    const groupClose =
      next.kind === "open" && next.name === "CodeGroup"
        ? findNextTag(source, next.end, protectedRanges)
        : null;
    if (
      groupClose?.kind === "close" &&
      groupClose.name === "CodeGroup" &&
      emitCodeGroup(next, groupClose)
    ) {
      if (warnings.length > 0) return kept();
      end = groupClose.end;
    } else if (next.kind === "close") {
      if (next.rawAttrs.length > 0)
        warn(warnings, source, next.attrsStart, `Closing </${next.name}> has attributes`);
      startLine(next.start);
      emit(`{% /${name} %}`, next.start, false);
    } else {
      if (next.kind === "open") openTags.push(next);
      const attrs = parseAttrs(next, name, source, warnings, notes);
      if (CALLOUT_VARIANTS.has(next.name))
        attrs.unshift(`variant=${JSON.stringify(CALLOUT_VARIANTS.get(next.name))}`);
      startLine(next.start);
      emit(
        `{% ${name}${attrs.length ? ` ${attrs.join(" ")}` : ""}${next.kind === "selfclose" ? " /%}" : " %}"}`,
        next.start,
        false,
      );
    }
    if (source[end] !== "\n" && source[end] !== "\r") {
      emit(eolAt(end), end, false);
      // The rest of the line now starts a line: its indentation must not make it code.
      while (source[end] === " " || source[end] === "\t") end++;
    }
    cursor = end;
  }
  const unclosed = openTags.pop();
  if (unclosed)
    nesting ??= {
      offset: unclosed.start,
      message: `<${unclosed.name}> is never closed; source kept`,
    };

  const out = finished.join("") + currentLine;
  // Conversion is transactional: never claim a partial or invalid migration.
  if (warnings.length > 0) return kept();
  for (const code of indentedCodeIn(source, tree, bomLength, lines, mdx ? null : bodyLines))
    warn(
      warnings,
      source,
      code,
      bodyLines.has(lineIndex(lines, code))
        ? "Indented text inside a component body would become a code block (MDX reads it as text); source kept"
        : "Indented text would become a code block once renamed to .md (MDX reads it as text); source kept",
    );
  if (nesting && warnings.length === 0) warn(warnings, source, nesting.offset, nesting.message);
  if (warnings.length > 0) return kept();
  if (moved.length > 0) {
    // Beside a tag this was paragraph text; on lines of its own, `>` or `[a]:` begins a block.
    let converted: SourceTree;
    try {
      converted = parseSource(out, bomLength, false);
    } catch (error) {
      if (!(error instanceof ContentLimitError)) throw error;
      warn(
        warnings,
        source,
        firstTag,
        `Converted content is not valid Topik content; source kept: ${error.message}`,
      );
      return kept();
    }
    const ends = new Map(
      collectParagraphs(converted, bomLength).map(({ start, end }) => [start, end]),
    );
    for (const { start, from, to } of moved) {
      const end = ends.get(from);
      if (end !== undefined && end >= to) continue;
      const line = lineIndex(lines, start);
      warnings.push({
        line: line + 1,
        column: start - lines[line] + 1,
        message:
          "Text beside a component tag would no longer be plain text on its own line; source kept",
      });
    }
    if (warnings.length > 0) return kept();
  }
  const validation = validateTopikContent(out);
  if (!validation.ok) {
    const prefix = changed
      ? "Converted content is not valid Topik content; source kept"
      : "Source is not valid Topik content; source kept";
    if (validation.diagnostics.length === 0) warn(warnings, source, firstTag, prefix);
    for (const diagnostic of validation.diagnostics) {
      const sourceLines = [
        ...new Set(diagnostic.lines.map((line) => outputLines[line - 1] ?? line)),
      ];
      const position =
        sourceLines.length > 0
          ? { line: sourceLines[0], column: 1 }
          : lineColumnAt(source, firstTag);
      const where = sourceLines.length > 1 ? ` (lines ${sourceLines.join(", ")})` : "";
      warnings.push({
        ...position,
        message: `${prefix}: ${diagnostic.message} [${diagnostic.id}]${where}`,
      });
    }
    return kept();
  }
  if (!changed) return kept();
  return { content: out, warnings, notes, changed: true };
}

interface DedentResult {
  source: string;
  /** Leading characters removed from each zero-based line. */
  strips: number[];
  /** Zero-based lines that belong to a converted component body. */
  bodyLines: Set<number>;
}

/**
 * Mintlify bodies are usually indented under their tag. MDX ignores that
 * indentation, but Markdown reads four or more spaces as code, so remove each
 * body's common indentation (cumulatively for nested components). Relative
 * indentation, such as nested lists and fenced code contents, is retained.
 */
function dedentBodies(
  source: string,
  tree: SourceTree,
  bomLength: number,
  bodyStart: number,
): DedentResult | { warning: { offset: number; message: string } } {
  const lines = lineStarts(source);
  const unchanged: DedentResult = {
    source,
    strips: lines.map(() => 0),
    bodyLines: new Set(),
  };
  const protectedRanges = collectProtectedRanges(tree, bomLength);
  // A footnote can start inside an indented body: dedent it, so that the conversion sees it.
  const containerRanges = collectContainerRanges(tree, bomLength, ["list", "blockquote"]);
  // Pairs are recorded in opening order, so parents precede their children.
  const pairs: Array<{ open: FoundTag; close?: FoundTag; parent: number }> = [];
  const stack: number[] = [];
  for (let cursor = bodyStart; ;) {
    const tag = findNextTag(source, cursor, protectedRanges);
    if (tag == null) break;
    if (tag.kind === "unclosed") {
      // Outside a component, the conversion decides whether this is indented code.
      if (stack.length === 0) break;
      // Inside one, Markdown could read the undedented tag as code and hide it.
      return { warning: { offset: tag.start, message: unterminatedMessage(source, tag) } };
    }
    cursor = tag.end;
    // Leave unsupported or container-nested source to the conversion's warnings.
    if (UNSUPPORTED_TAGS.has(tag.name)) return unchanged;
    const container = containerRanges[firstRangeAfter(containerRanges, tag.start)];
    if (container && tag.start >= container.start) return unchanged;
    if (tag.kind === "open") {
      // Deeper nesting fails target validation; bound the per-line work here.
      if (stack.length >= CONTENT_LIMITS.treeDepth) return unchanged;
      pairs.push({ open: tag, parent: stack.at(-1) ?? -1 });
      stack.push(pairs.length - 1);
    } else if (tag.kind === "close") {
      const top = stack.pop();
      if (top === undefined || pairs[top].open.name !== tag.name) return unchanged;
      pairs[top].close = tag;
    }
  }
  if (stack.length > 0 || pairs.length === 0) return unchanged;

  // Fenced code content keeps its own indentation rules: strip it "up to" the
  // body indentation, as the fence itself would, without counting it.
  const fenceLines = new Set<number>();
  collectNodes(tree, (node) => {
    if (node.type !== "code") return;
    const start = node.position!.start.offset! + bomLength;
    if (isIndentedCodeNode(source, start)) return;
    const end = node.position!.end.offset! + bomLength;
    for (let line = lineIndex(lines, start) + 1; line <= lineIndex(lines, end); line++)
      fenceLines.add(line);
  });

  const strips = lines.map(() => 0);
  const bodyLines = new Set<number>();
  const skipped = new Set<number>();
  const lineText = (line: number): string =>
    source.slice(lines[line], line + 1 < lines.length ? lines[line + 1] : source.length);
  const indentation = (line: number): string =>
    /^[ \t]*/u.exec(lineText(line).slice(strips[line]))![0];
  const blank = (line: number): boolean => !/\S/u.test(lineText(line));
  for (const [index, pair] of pairs.entries()) {
    const openLine = lineIndex(lines, pair.open.start);
    if (
      pair.parent >= 0
        ? skipped.has(pair.parent)
        : isIndentedCode(source, lines, openLine, pair.open.start)
    ) {
      // Markdown reads a top-level tag indented as code: it is not converted.
      skipped.add(index);
      continue;
    }
    const close = pair.close!;
    const closeLine = lineIndex(lines, close.start);
    // A multi-line opening tag ends on a later line; its attributes are not body.
    const openEndLine = lineIndex(lines, pair.open.end - 1);
    const body: number[] = [];
    for (let line = openEndLine + 1; line < closeLine; line++) body.push(line);
    if (closeLine > openEndLine && /\S/u.test(source.slice(lines[closeLine], close.start)))
      body.push(closeLine);
    for (const line of body) bodyLines.add(line);
    const counted = body.filter((line) => !blank(line) && !fenceLines.has(line));
    if (counted.length === 0) continue;
    const widths = counted.map((line) => indentation(line));
    const prefix = widths.reduce((shortest, width) =>
      width.length < shortest.length ? width : shortest,
    );
    for (const line of body) {
      if (blank(line)) continue;
      const width = indentation(line);
      if (!width.startsWith(prefix) && !prefix.startsWith(width))
        return {
          warning: {
            offset: lines[line],
            message: `Indentation inside <${pair.open.name}> mixes tabs and spaces and cannot be removed safely; source kept`,
          },
        };
    }
    if (prefix.length === 0) continue;
    for (const line of body) strips[line] += Math.min(prefix.length, indentation(line).length);
  }
  if (strips.every((strip) => strip === 0)) return { ...unchanged, bodyLines };
  let dedented = "";
  for (const [line, start] of lines.entries())
    dedented += source.slice(
      start + strips[line],
      line + 1 < lines.length ? lines[line + 1] : source.length,
    );
  return { source: dedented, strips, bodyLines };
}

function isIndentedCode(source: string, lines: number[], line: number, tagStart: number): boolean {
  const prefix = source.slice(lines[line], tagStart);
  if (/\S/u.test(prefix)) return false;
  let columns = 0;
  for (const character of prefix)
    columns = character === "\t" ? columns + 4 - (columns % 4) : columns + 1;
  return columns >= 4;
}

function indentedCodeIn(
  source: string,
  tree: SourceTree,
  bomLength: number,
  lines: number[],
  /** Lines to inspect; null inspects the whole document (MDX has no indented code). */
  bodyLines: ReadonlySet<number> | null,
): number[] {
  const offsets: number[] = [];
  collectNodes(tree, (node) => {
    if (node.type !== "code") return;
    const start = node.position!.start.offset! + bomLength;
    // Indented code starts at its indentation; fenced code starts at its fence.
    if (
      (bodyLines === null || bodyLines.has(lineIndex(lines, start))) &&
      isIndentedCodeNode(source, start)
    )
      offsets.push(start);
  });
  return offsets;
}

/** What MDX reads as the start of a JSX tag or fragment; `a < b` and `<3` are not. */
const MDX_JSX_RE = /<(?=[/>$_\p{ID_Start}])\/?[$\u200c\u200d\p{ID_Continue}.:-]*>?/uy;
const MDX_ESM_RE = /^(?:import|export)(?=[\s{*])/u;

/** MDX-only syntax that Topik would silently render as prose. */
function findMdxOnlySyntax(
  source: string,
  tree: SourceTree,
  bomLength: number,
  bodyStart: number,
): Array<{ offset: number; message: string }> {
  const found: Array<{ offset: number; message: string }> = [];
  const esm = new Set<unknown>();
  for (const node of tree.children) {
    if (node.type !== "paragraph") continue;
    const start = node.position!.start.offset! + bomLength;
    // A start right after the initial BOM is the beginning of the document.
    if (start < bodyStart || (start > bomLength && !/[\r\n]/u.test(source[start - 1]))) continue;
    if (!MDX_ESM_RE.test(source.slice(start, start + 7))) continue;
    esm.add(node);
    found.push({
      offset: start,
      message: "MDX import/export statements have no Topik equivalent; source kept",
    });
  }
  // The conversion handles or reports these itself. Nodes are visited in source order.
  const protectedRanges = collectProtectedRanges(tree, bomLength);
  let known = findNextTag(source, bodyStart, protectedRanges);
  let commentEnd = 0;
  const lastCommentEnd = source.lastIndexOf("-->");
  const visitJsx = (start: number, end: number): void => {
    for (let i = source.indexOf("<", start); i >= 0 && i < end; i = source.indexOf("<", i + 1)) {
      if (i < commentEnd || isEscaped(source, i, start)) continue;
      while (known && known.end <= i) known = findNextTag(source, known.end, protectedRanges);
      if (known && i >= known.start) continue;
      // Validation reports a comment; one with blank lines is still text here.
      if (source.startsWith("<!--", i) && i < lastCommentEnd) {
        commentEnd = source.indexOf("-->", i) + 3;
        continue;
      }
      MDX_JSX_RE.lastIndex = i;
      const tag = MDX_JSX_RE.exec(source)?.[0];
      if (tag !== undefined)
        found.push({
          offset: i,
          message: `MDX reads ${tag} as JSX, which has no Topik equivalent; source kept`,
        });
    }
  };
  const visit = (node: SourceNode): void => {
    // MDX parses expressions in link labels and image alt text; destinations
    // and titles are literal strings and are not label children.
    if (node.type === "link" || node.type === "linkReference") {
      node.children?.forEach(visit);
      return;
    }
    if (node.type === "image" || node.type === "imageReference") {
      (node as ImageNode).topikLabel?.forEach(visit);
      return;
    }
    if (PROTECTED_NODE_TYPES.has(node.type) || esm.has(node)) return;
    if (node.type === "text") {
      const start = node.position!.start.offset! + bomLength;
      const end = node.position!.end.offset! + bomLength;
      for (let i = source.indexOf("{", start); i >= 0 && i < end; i = source.indexOf("{", i + 1)) {
        if (!isEscaped(source, i, start))
          found.push({
            offset: i,
            message: "MDX expressions ({\u2026}) have no Topik equivalent; source kept",
          });
      }
      visitJsx(start, end);
    }
    node.children?.forEach(visit);
  };
  visit(tree as SourceNode);
  return found.sort((a, b) => a.offset - b.offset);
}

/** Whether an odd number of backslashes, none before `from`, precedes an offset. */
function isEscaped(source: string, offset: number, from: number): boolean {
  let backslashes = 0;
  for (let i = offset - 1; i >= from && source[i] === "\\"; i--) backslashes++;
  return backslashes % 2 !== 0;
}

interface FoundTag {
  start: number;
  end: number;
  kind: "open" | "close" | "selfclose" | "unclosed";
  name: string;
  rawAttrs: string;
  attrsStart: number;
}

function findNextTag(
  source: string,
  from: number,
  protectedRanges: SourceRange[],
): FoundTag | null {
  let i = from;
  let rangeIndex = firstRangeAfter(protectedRanges, from);
  while (i < source.length) {
    const range = protectedRanges[rangeIndex];
    if (range && i >= range.start) {
      i = range.end;
      rangeIndex++;
      continue;
    }
    if (source[i] !== "<") {
      i++;
      continue;
    }
    if (isEscaped(source, i, 0)) {
      i++;
      continue;
    }
    const isClose = source[i + 1] === "/";
    const nameStart = isClose ? i + 2 : i + 1;
    TAG_NAME_RE.lastIndex = nameStart;
    const nameMatch = TAG_NAME_RE.exec(source);
    if (!nameMatch) {
      i++;
      continue;
    }
    const name = nameMatch[0];
    const afterName = nameStart + name.length;
    if (!(afterName === source.length || /[\s>/]/u.test(source[afterName]))) {
      i++;
      continue;
    }
    if (!CALLOUT_VARIANTS.has(name) && !BLOCK_TAGS.has(name) && !UNSUPPORTED_TAGS.has(name)) {
      i++;
      continue;
    }

    const tagEnd = findTagEnd(source, afterName);
    if (tagEnd < 0) {
      return {
        start: i,
        end: source.length,
        kind: "unclosed",
        name,
        rawAttrs: "",
        attrsStart: afterName,
      };
    }

    const interior = source.slice(afterName, tagEnd);
    const isSelfClose = !isClose && /\/\s*$/u.test(interior);
    const rawInterior = isSelfClose ? interior.replace(/\/\s*$/u, "") : interior;
    const leadingWs = rawInterior.length - rawInterior.trimStart().length;
    const rawAttrs = rawInterior.trim();
    const attrsStart = afterName + leadingWs;

    const kind: FoundTag["kind"] = isClose ? "close" : isSelfClose ? "selfclose" : "open";
    return { start: i, end: tagEnd + 1, kind, name, rawAttrs, attrsStart };
  }
  return null;
}

function unterminatedMessage(source: string, tag: FoundTag): string {
  const slash = source[tag.start + 1] === "/" ? "/" : "";
  return `Unterminated <${slash}${tag.name}> tag cannot be converted safely; source kept`;
}

function findTagEnd(source: string, from: number): number {
  let inQuote: '"' | "'" | null = null;
  let braceDepth = 0;
  for (let j = from; j < source.length; j++) {
    const ch = source[j];
    if (inQuote) {
      if (ch === inQuote) inQuote = null;
    } else {
      if (ch === '"' || ch === "'") inQuote = ch;
      else if (ch === "{") braceDepth++;
      else if (ch === "}") {
        if (braceDepth > 0) braceDepth--;
      } else if (ch === ">" && braceDepth === 0) return j;
    }
  }
  return -1;
}

function parseAttrs(
  tag: FoundTag,
  targetName: string,
  source: string,
  warnings: TransformWarning[],
  notes: TransformWarning[],
): string[] {
  const attrs: string[] = [];
  const raw = tag.rawAttrs;
  const definitions = components[targetName].attributes;
  const aliases = ATTRIBUTE_ALIASES.get(tag.name) ?? {};
  const seen = new Set<string>();
  let previousEnd = 0;
  while (previousEnd < raw.length) {
    SPACE_RE.lastIndex = previousEnd;
    SPACE_RE.exec(raw);
    ATTR_RE.lastIndex = SPACE_RE.lastIndex;
    const match = ATTR_RE.exec(raw);
    // Text that is no attribute keeps the page as it is, so what follows it need not be read.
    if (match === null) break;
    previousEnd = ATTR_RE.lastIndex;
    const [, sourceName, doubleQuoted, singleQuoted, jsExpression] = match;
    const offset = tag.attrsStart + match.index;
    // JSX quoted attributes preserve backslashes literally; they are not JS strings.
    let value = doubleQuoted ?? singleQuoted;
    let literal: "string" | "number" | "boolean" = "string";
    if (jsExpression !== undefined) {
      // Only literal numbers and booleans are static; anything else is code.
      value = jsExpression.slice(1, -1).trim();
      if (value === "true" || value === "false") literal = "boolean";
      else if (NUMBER_LITERAL_RE.test(value)) literal = "number";
      else {
        warn(warnings, source, offset, `Dynamic JSX attribute ${sourceName} is unsupported`);
        continue;
      }
    } else if (value === undefined) {
      // JSX boolean shorthand: `<Accordion defaultOpen>`.
      value = "true";
      literal = "boolean";
    }
    const name = Object.hasOwn(aliases, sourceName) ? aliases[sourceName] : sourceName;
    if (
      !Object.hasOwn(definitions, name) &&
      literal === "string" &&
      DROPPABLE_ATTRIBUTES.get(tag.name)?.has(sourceName)
    ) {
      warn(
        notes,
        source,
        offset,
        `Attribute ${sourceName} on <${tag.name}> has no Topik equivalent and was dropped`,
      );
      continue;
    }
    if (
      !Object.hasOwn(definitions, name) ||
      seen.has(name) ||
      (targetName === "callout" && name === "variant")
    ) {
      warn(warnings, source, offset, `Attribute ${sourceName} is unsupported on <${tag.name}>`);
      continue;
    }
    seen.add(name);
    if (
      literal === "string" &&
      (/\p{Cc}/u.test(value) || /&(?:#\w+|[a-z][a-z0-9]+);/iu.test(value))
    ) {
      warn(warnings, source, offset, `Attribute ${sourceName} cannot be converted safely`);
      continue;
    }
    const definition = definitions[name];
    if (definition.type === "boolean") {
      if (literal === "number" || (value !== "true" && value !== "false"))
        warn(warnings, source, offset, `Attribute ${sourceName} requires a boolean`);
      else {
        // JSX passes the text "false", which a component can treat as true.
        if (literal === "string" && value === "false")
          warn(
            notes,
            source,
            offset,
            `Attribute ${sourceName} on <${tag.name}> is the text "false", which JSX does not read as the boolean; converted to ${name}=false, check that this is what the page showed`,
          );
        attrs.push(`${name}=${value}`);
      }
    } else if (definition.type === "number") {
      const number = Number(value);
      if (
        literal === "boolean" ||
        !value.trim() ||
        !Number.isFinite(number) ||
        String(number) !== value
      )
        warn(warnings, source, offset, `Attribute ${sourceName} requires a finite number`);
      else attrs.push(`${name}=${value}`);
    } else if (literal !== "string") {
      warn(warnings, source, offset, `Attribute ${sourceName} requires a string`);
    } else {
      attrs.push(`${name}=${JSON.stringify(value)}`);
    }
  }
  if (raw.slice(previousEnd).trim())
    warn(warnings, source, tag.attrsStart + previousEnd, `Unsupported attributes on <${tag.name}>`);
  return attrs;
}

function warn(warnings: TransformWarning[], source: string, offset: number, message: string): void {
  warnings.push({ ...lineColumnAt(source, offset), message });
}

function lineColumnAt(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset; i++) {
    if (source[i] === "\n" || (source[i] === "\r" && source[i + 1] !== "\n")) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

interface SourceRange {
  start: number;
  end: number;
}

interface SourceNode {
  type: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: SourceNode[];
}

const PROTECTED_NODE_TYPES = new Set([
  "code",
  "inlineCode",
  "link",
  "linkReference",
  "image",
  "imageReference",
  "definition",
  "topikProtectedMarker",
]);

function protectedMarkersFromMarkdown(): Extension {
  // Retain Topik's paragraph boundaries and opaque directive headers without
  // grouping their children: actual JSX inside a directive body still migrates.
  const enter: Handle = function (token) {
    this.enter({ type: "topikProtectedMarker" } as never, token);
  };
  const exit: Handle = function (token) {
    this.exit(token);
  };
  const enterJsx: Handle = function (token) {
    // Count structural headers toward tree admission without making them opaque.
    this.enter({ type: "topikJsxBoundary" } as never, token);
  };
  return {
    enter: {
      topikTextTag: enter,
      topikFlowTag: enter,
      topikHeadingId: enter,
      topikJsxFlowBoundary: enterJsx,
    },
    exit: {
      topikTextTag: exit,
      topikFlowTag: exit,
      topikHeadingId: exit,
      topikJsxFlowBoundary: exit,
    },
  };
}

type ImageNode = SourceNode & { topikLabel?: SourceNode[] };

function imageLabelsFromMarkdown(): Extension {
  // Image alt text is flattened to a string; keep the parsed label children so
  // MDX-only syntax inside alt text can be located. The closing label marker is
  // entered last, once the label's children are complete.
  const enterLabelMarker: Handle = function () {
    const fragment = this.stack.at(-1) as unknown as SourceNode;
    const node = this.stack.at(-2) as unknown as ImageNode | undefined;
    if (node?.type === "image") node.topikLabel = [...(fragment.children ?? [])];
  };
  return { enter: { labelMarker: enterLabelMarker } };
}

function collectProtectedRanges(tree: SourceNode, offset: number): SourceRange[] {
  const ranges: SourceRange[] = [];
  function visit(node: SourceNode): void {
    // Resource titles, destinations and image alt text are opaque Markdown
    // values, not JSX bodies. Protect the whole resource: the block components
    // migrated here cannot be nested inside an inline link label either.
    if (PROTECTED_NODE_TYPES.has(node.type)) {
      ranges.push({
        start: node.position!.start.offset! + offset,
        end: node.position!.end.offset! + offset,
      });
    } else {
      node.children?.forEach(visit);
    }
  }
  visit(tree);
  return ranges;
}

function collectContainerRanges(
  tree: SourceNode,
  offset: number,
  types: readonly string[],
): SourceRange[] {
  const ranges: SourceRange[] = [];
  function visit(node: SourceNode): void {
    if (types.includes(node.type)) {
      ranges.push({
        start: node.position!.start.offset! + offset,
        end: node.position!.end.offset! + offset,
      });
    } else {
      node.children?.forEach(visit);
    }
  }
  visit(tree);
  return ranges;
}

function collectParagraphs(tree: SourceTree, offset: number): SourceRange[] {
  const ranges: SourceRange[] = [];
  collectNodes(tree, (node) => {
    if (node.type === "paragraph")
      ranges.push({
        start: node.position!.start.offset! + offset,
        end: node.position!.end.offset! + offset,
      });
  });
  return ranges;
}

const INLINE_CONTEXTS = new Map([
  ["paragraph", "a paragraph with other text"],
  ["heading", "a Markdown heading"],
  ["table", "a Markdown table"],
]);

/**
 * Tags in a phrasing context, mapped to that context's description. Block
 * components always start their own lines, so converting a tag in a table
 * cell, a heading or among paragraph text would move or split that content.
 * A paragraph that holds only components (as `<Note>Hi</Note>` does) is a
 * block position, as MDX itself reads it. The same holds within each component:
 * its body is either text or components.
 */
function findInlineTags(
  source: string,
  tree: SourceTree,
  bomLength: number,
  bodyStart: number,
  protectedRanges: SourceRange[],
): Map<number, string> {
  const ranges: Array<SourceRange & { type: string }> = [];
  collectNodes(tree, (node) => {
    if (!INLINE_CONTEXTS.has(node.type)) return;
    const start = node.position!.start.offset! + bomLength;
    const end = node.position!.end.offset! + bomLength;
    // Paragraphs, headings and tables do not nest within each other.
    if (ranges.length === 0 || start >= ranges.at(-1)!.end)
      ranges.push({ start, end, type: node.type });
  });
  const inline = new Map<number, string>();
  if (ranges.length === 0) return inline;
  let index = 0;
  let group: FoundTag[] = [];
  // Where the last tag before the group ends: a multi-line tag can reach into the range.
  let earlier = bodyStart;
  let previous = bodyStart;
  const flush = (): void => {
    if (group.length === 0) return;
    const range = ranges[index];
    // One level for each component body, and for what surrounds the components: its tags, and
    // whether it has text. Closers may end components opened before the range.
    type Level = { tags: FoundTag[]; text: boolean };
    const levels: Level[] = [{ tags: [], text: false }];
    const open = [levels[0]];
    let position = Math.max(range.start, earlier);
    const addText = (end: number): void => {
      if (/[^ \t\r\n]/u.test(source.slice(position, end))) open.at(-1)!.text = true;
    };
    const enter = (at: number): void => {
      const level: Level = { tags: [], text: false };
      levels.push(level);
      open.splice(at, 0, level);
    };
    for (const tag of group) {
      addText(tag.start);
      position = tag.end;
      if (tag.kind === "close") {
        if (open.length === 1) enter(0);
        open.pop();
      }
      open.at(-1)!.tags.push(tag);
      if (tag.kind === "open") enter(open.length);
    }
    addText(range.end);
    for (const level of levels)
      if (range.type !== "paragraph" || level.text)
        for (const tag of level.tags) inline.set(tag.start, INLINE_CONTEXTS.get(range.type)!);
    group = [];
  };
  for (let cursor = bodyStart; ;) {
    const tag = findNextTag(source, cursor, protectedRanges);
    if (tag == null || tag.kind === "unclosed") break;
    cursor = tag.end;
    while (index < ranges.length && ranges[index].end <= tag.start) {
      flush();
      index++;
      earlier = previous;
    }
    previous = tag.end;
    if (index >= ranges.length) break;
    if (tag.start >= ranges[index].start) group.push(tag);
    else earlier = tag.end;
  }
  if (index < ranges.length) flush();
  return inline;
}

interface Fence extends SourceRange {
  /** End of the opening fence line, before its line ending. */
  infoEnd: number;
}

function collectFences(source: string, tree: SourceTree, bomLength: number): Fence[] {
  const fences: Fence[] = [];
  collectNodes(tree, (node) => {
    if (node.type !== "code") return;
    const start = node.position!.start.offset! + bomLength;
    if (isIndentedCodeNode(source, start)) return;
    const end = node.position!.end.offset! + bomLength;
    const infoEnd = Math.min(nextLineEnd(source, start)?.index ?? end, end);
    fences.push({ start, end, infoEnd });
  });
  return fences;
}

function isIndentedCodeNode(source: string, start: number): boolean {
  return source[start] === " " || source[start] === "\t";
}

function collectNodes(tree: SourceTree, callback: (node: SourceNode) => void): void {
  const visit = (node: SourceNode): void => {
    callback(node);
    node.children?.forEach(visit);
  };
  visit(tree as SourceNode);
}

function nextLineEnd(source: string, from: number): RegExpExecArray | null {
  const lineEnd = new RegExp(LINE_END_RE);
  lineEnd.lastIndex = from;
  return lineEnd.exec(source);
}

/** Line starts after LF, CRLF and lone CR terminators, as Markdown reads them. */
function lineStarts(source: string): number[] {
  const starts = [0];
  for (const end of source.matchAll(LINE_END_RE)) starts.push(end.index + end[0].length);
  return starts;
}

/** Zero-based index of the line containing an offset. */
function lineIndex(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >>> 1;
    if (starts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

function firstRangeAfter(ranges: SourceRange[], offset: number): number {
  let start = 0;
  let end = ranges.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (ranges[middle].end <= offset) start = middle + 1;
    else end = middle;
  }
  return start;
}
