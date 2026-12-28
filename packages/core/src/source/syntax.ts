import {
  parseDocument,
  stringify,
  isMap,
  isSeq,
  isScalar,
  isNode,
  type Node,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import { parseConfigurationText, parseSafeConfigurationYaml } from "../compile/config";
import { createHash } from "node:crypto";

export interface SourceByteRange {
  start: number;
  end: number;
}
export interface SourceFieldEvidence {
  selector: string;
  value?: SourceByteRange;
  entry?: SourceByteRange;
  insertion: number;
}
export interface SourceByteEdit extends SourceByteRange {
  selector: string;
  oldSha256: string;
  replacement: Uint8Array;
}
interface FlowSyntax {
  padding: string;
  separators: SourceByteRange[];
  trailing: boolean;
  entries: Array<{ selector: string; content: SourceByteRange }>;
}

/** Commas in comments and nested values are never collection delimiters. */
function flowDelimiters(collection: YAMLMap | YAMLSeq) {
  const token = collection.srcToken;
  if (token?.type !== "flow-collection") throw new TypeError("Missing flow syntax");
  const closing = token.end.find(
    (part) => part.type === "flow-map-end" || part.type === "flow-seq-end",
  );
  const commas = token.items.flatMap((item) =>
    item.start.filter((part) => part.type === "comma").map((part) => part.offset),
  );
  // Node ranges omit explicit-key indicators and anchor/tag properties. These
  // tokens are part of the selected entry, not trivia belonging to its neighbor.
  const starts = token.items.map(
    (item) =>
      item.start.find((part) => !["comma", "space", "newline", "comment"].includes(part.type))
        ?.offset,
  );
  const count = collection.items.length;
  if (!closing || commas.length < Math.max(0, count - 1) || commas.length > count)
    throw new TypeError("Ambiguous flow delimiters");
  return {
    insertion: closing.offset,
    indent: token.indent,
    starts,
    commas,
    trailing: count > 0 && commas.length === count,
  };
}

function flowInsertionPadding(raw: string, offset: number, indent: number): string {
  // A closing delimiter may be less indented than the flow's values. Keep its
  // anchor, but ensure new values on that line satisfy YAML's block indentation.
  const line = raw.slice(raw.lastIndexOf("\n", offset - 1) + 1, offset);
  return /^ *$/.test(line) ? " ".repeat(Math.max(0, indent + 1 - line.length)) : "";
}

/**
 * The end of a block collection or entry. After a trailing comment, the parser's end offset
 * includes the indentation of the next, less indented line. That indentation belongs to the
 * next entry, so such an end moves back to the start of its line. Spaces that end the text
 * indent nothing and can be the content of a block scalar, so they stay.
 */
function blockEnd(raw: string, end: number): number {
  if (end === raw.length) return end;
  let start = end;
  while (raw[start - 1] === " ") start--;
  return raw[start - 1] === "\n" ? start : end;
}
export const sourceHash = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");
export const encodeSource = (text: string): Uint8Array => new TextEncoder().encode(text);

/**
 * Map UTF-16 offsets of `text` to UTF-8 byte offsets in one pass. Each result equals
 * `encodeSource(text.slice(0, offset)).length`, including offsets that split a surrogate pair
 * (the lone half encodes as U+FFFD), without re-encoding the prefix for every lookup.
 */
export function utf8Offsets(text: string): (offset: number) => number {
  const offsets = new Uint32Array(text.length + 1);
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    offsets[index] = bytes;
    const unit = text.charCodeAt(index);
    const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
    if (unit >= 0xd800 && unit <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      // A slice ending between the halves keeps a lone high surrogate: U+FFFD, three bytes.
      offsets[index + 1] = bytes + 3;
      bytes += 4;
      index++;
      continue;
    }
    bytes += unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3;
  }
  offsets[text.length] = bytes;
  return (offset) => offsets[Math.max(0, Math.min(text.length, offset))];
}
export const decodeSource = (bytes: Uint8Array): string =>
  // Keep the BOM so syntax ranges and replay refer to the exact original bytes.
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

function emptyFrontmatter(raw: string): boolean {
  // Only Markdown permits a missing mapping. Explicit nulls, directives and
  // other YAML values still go through the strict mapping inspector.
  return raw.split(/\r\n|\r|\n/).every((line) => /^[ \t]*(?:#[^\r\n]*)?$/.test(line));
}

/**
 * Compilation ends frontmatter lines at a lone CR, and the YAML parser does not. LF takes as many
 * bytes, so offsets in the result are offsets in `raw`.
 */
const loneCrToLf = (raw: string): string => raw.replace(/\r(?!\n)/gu, "\n");

export function inspectFrontmatterSyntax(
  source: string,
): Pick<ReturnType<typeof inspectSourceSyntax>, "fields" | "value"> {
  const raw = loneCrToLf(source);
  if (!emptyFrontmatter(raw)) return inspectSourceSyntax(raw);
  parseSafeConfigurationYaml(raw);
  return {
    fields: new Map([["+", { selector: "+", insertion: encodeSource(raw).length }]]),
    value: {},
  };
}

export function patchFrontmatterFields(
  raw: string,
  updates: Readonly<Record<string, unknown>>,
  eol: string,
): { bytes: Uint8Array; edits: SourceByteEdit[] } {
  const parsed = loneCrToLf(raw);
  if (parsed !== raw || eol === "\r") {
    // Plan on the text the parser reads, then apply the edits to the original bytes.
    const base = encodeSource(raw);
    const edits = patchFrontmatterFields(parsed, updates, eol === "\r" ? "\n" : eol).edits.map(
      (edit) => ({
        ...edit,
        oldSha256: sourceHash(base.slice(edit.start, edit.end)),
        // Values are written with escaped line breaks, so every LF here ends a line.
        replacement:
          eol === "\r"
            ? encodeSource(decodeSource(edit.replacement).replaceAll("\n", eol))
            : edit.replacement,
      }),
    );
    return { bytes: replaySourceByteEdits(base, edits), edits };
  }
  if (!emptyFrontmatter(raw)) return patchSourceFields(raw, updates, false, eol);
  const syntax = inspectFrontmatterSyntax(raw);
  const base = encodeSource(raw);
  const entries = Object.entries(updates).filter(([, value]) => value !== undefined);
  if (!entries.length) return { bytes: base, edits: [] };
  if (entries.some(([selector]) => selector.includes("/")))
    throw new TypeError("Nested insertion needs an existing map");
  const insertion = syntax.fields.get("+")!.insertion;
  const text = `${raw && !raw.endsWith("\n") ? eol : ""}${yamlFields(entries, eol)}`;
  const edits = [
    {
      start: insertion,
      end: insertion,
      selector: entries.map(([selector]) => selector).join(","),
      oldSha256: sourceHash(new Uint8Array()),
      replacement: encodeSource(text),
    },
  ];
  const bytes = replaySourceByteEdits(base, edits);
  inspectSourceSyntax(decodeSource(bytes));
  return { bytes, edits };
}

/**
 * The selector segment of a sequence item: Persons, sources and modules by their key, Course
 * module pages by their name, and anything else by position. Undefined for a keyed item whose
 * key is not a string; such an item has no field evidence.
 */
export function sourceSequenceItemIdentity(
  selector: string,
  value: unknown,
  index: number,
): string | undefined {
  if (
    (selector === "persons" || selector === "sources" || selector === "modules") &&
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  ) {
    const record = value as Record<string, unknown>;
    const key =
      selector !== "sources" ? record.id : `${String(record.kind)}/${String(record.config)}`;
    return typeof key === "string" ? encodeURIComponent(key) : undefined;
  }
  if (/^modules\/[^/]+\/pages$/.test(selector) && typeof value === "string")
    return encodeURIComponent(value);
  return String(index);
}

/** All offsets exposed outside the parser are UTF-8 byte offsets in the immutable base. */
export function inspectSourceSyntax(raw: string, json = false) {
  // Configuration loading accepts a leading BOM; JSON validation excludes only
  // that marker while the YAML syntax parser retains original source positions.
  parseConfigurationText(raw, json);
  const document = parseDocument(raw, {
    schema: "core",
    strict: true,
    // Both parsers above reject duplicate keys, without comparing each key with all others.
    uniqueKeys: false,
    keepSourceTokens: true,
  });
  if (document.errors.length || document.warnings.length || !isMap(document.contents))
    throw new TypeError("Expected a safe mapping");
  const root = document.contents;
  const byte = utf8Offsets(raw);
  const range = (start: number, end: number): SourceByteRange => ({
    start: byte(start),
    end: byte(end),
  });
  const valueSpan = (node: Node) => {
    const [start, end] = node.range!;
    const block = (isMap(node) || isSeq(node)) && !node.flow;
    return range(start, block ? blockEnd(raw, end) : end);
  };
  const fields = new Map<string, SourceFieldEvidence>();
  const values = new Map<string, unknown>();
  const maps = new Map<string, YAMLMap>();
  const sequences = new Map<string, import("yaml").YAMLSeq>();
  const flows = new Map<string, FlowSyntax>();
  // A flow separator owns the whitespace after it, so removing an entry with its comma leaves
  // no gap or blank line. A comment keeps the space before it: `a# x` would read as text.
  const separatorEnd = (comma: number) => {
    let end = comma + 1;
    while (/[ \t\r\n]/u.test(raw[end] ?? "")) end++;
    return raw[end] === "#" ? comma + 1 : end;
  };
  const separator = (comma: number) => range(comma, separatorEnd(comma));

  const inspectMap = (map: YAMLMap, prefix = "") => {
    if (!map.range) throw new TypeError("Missing syntax ranges");
    // An implicit pair in a flow sequence has no map delimiters of its own.
    // Keep the parent value/record inspectable without inventing nested anchors.
    if (map.flow && map.srcToken?.type !== "flow-collection") return;
    const delimiters = map.flow ? flowDelimiters(map) : undefined;
    const insertionChar = delimiters?.insertion ?? blockEnd(raw, map.range[1]);
    const flow: FlowSyntax | undefined = delimiters
      ? {
          padding: flowInsertionPadding(raw, insertionChar, delimiters.indent),
          separators: delimiters.commas.map(separator),
          trailing: delimiters.trailing,
          entries: [],
        }
      : undefined;
    if (flow) flows.set(prefix, flow);
    maps.set(prefix, map);
    fields.set(`${prefix}+`, { selector: `${prefix}+`, insertion: byte(insertionChar) });
    for (let index = 0; index < map.items.length; index++) {
      const pair = map.items[index];
      if (
        !isScalar(pair.key) ||
        typeof pair.key.value !== "string" ||
        !pair.key.range ||
        !isNode(pair.value) ||
        !pair.value.range
      )
        throw new TypeError("Ambiguous mapping entry");
      const selector = `${prefix}${encodeURIComponent(pair.key.value)}`;
      const value = pair.value as Node;
      const valueRange = value.range!;
      let entryStart = pair.key.range[0];
      let entryEnd = blockEnd(raw, valueRange[2]);
      values.set(selector, value.toJSON());
      if (delimiters && flow) {
        entryStart = delimiters.starts[index] ?? entryStart;
        entryEnd = valueRange[1];
        flow.entries.push({ selector, content: range(entryStart, entryEnd) });
        const next = map.items[index + 1]?.key;
        const comma = delimiters.commas[index];
        if (comma !== undefined) {
          const limit = next && isScalar(next) && next.range ? next.range[0] : insertionChar;
          if (comma < entryEnd || comma >= limit) throw new TypeError("Missing separator");
          entryEnd = separatorEnd(comma);
        }
        if (index > 0) {
          const previous = map.items[index - 1].value as Node;
          if (!previous.range) throw new TypeError("Missing syntax ranges");
          const comma = delimiters.commas[index - 1];
          if (comma < previous.range[1] || comma >= entryStart)
            throw new TypeError("Missing separator");
          entryStart = comma;
        }
      } else {
        // Scalar ranges exclude key tags, anchors and explicit-key indicators.
        // These tokens belong to this entry and must not survive its deletion.
        const token = map.srcToken;
        if (token?.type === "block-map")
          entryStart =
            token.items[index].start.find((part) =>
              ["explicit-key-ind", "tag", "anchor"].includes(part.type),
            )?.offset ?? entryStart;
        const lineStart = raw.lastIndexOf("\n", entryStart - 1) + 1;
        if (/^[ \t]*$/.test(raw.slice(lineStart, entryStart))) entryStart = lineStart;
      }
      fields.set(selector, {
        selector,
        value: valueSpan(value),
        entry: range(entryStart, entryEnd),
        insertion: byte(insertionChar),
      });
      if (isMap(value)) inspectMap(value, `${selector}/`);
      if (isSeq(value)) inspectSequence(value, selector);
    }
  };
  const inspectSequence = (sequence: import("yaml").YAMLSeq, selector: string) => {
    sequences.set(selector, sequence);
    const delimiters = sequence.flow ? flowDelimiters(sequence) : undefined;
    const insertionChar = delimiters?.insertion ?? blockEnd(raw, sequence.range![1]);
    const flow: FlowSyntax | undefined = delimiters
      ? {
          padding: flowInsertionPadding(raw, insertionChar, delimiters.indent),
          separators: delimiters.commas.map(separator),
          trailing: delimiters.trailing,
          entries: [],
        }
      : undefined;
    if (flow) flows.set(selector, flow);
    fields.set(`${selector}/+`, {
      selector: `${selector}/+`,
      insertion: byte(insertionChar),
    });
    for (const [index, child] of sequence.items.entries()) {
      if (!isNode(child) || !child.range) throw new TypeError("Missing sequence ranges");
      const identity = sourceSequenceItemIdentity(selector, child.toJSON(), index);
      if (identity === undefined) continue;
      const itemSelector = `${selector}/${identity}`;
      let start = child.range[0];
      let end = blockEnd(raw, child.range[2]);
      if (delimiters && flow) {
        start = delimiters.starts[index] ?? start;
        end = child.range[1];
        flow.entries.push({ selector: itemSelector, content: range(start, end) });
        const comma = delimiters.commas[index];
        if (comma !== undefined) {
          const next = sequence.items[index + 1] as Node | undefined;
          if (comma < end || comma >= (next?.range?.[0] ?? insertionChar))
            throw new TypeError("Missing separator");
          end = separatorEnd(comma);
        }
        if (index > 0) {
          const comma = delimiters.commas[index - 1];
          if (comma < (sequence.items[index - 1] as Node).range![1] || comma >= start)
            throw new TypeError("Missing separator");
          start = comma;
        }
      } else {
        const lineStart = raw.lastIndexOf("\n", start - 1) + 1;
        if (/^[ \t]*-\s*$/.test(raw.slice(lineStart, start))) start = lineStart;
      }
      fields.set(itemSelector, {
        selector: itemSelector,
        value: valueSpan(child),
        entry: range(start, end),
        insertion: byte(sequence.flow ? sequence.range![1] : insertionChar),
      });
      values.set(itemSelector, child.toJSON());
      if (isMap(child)) inspectMap(child, `${itemSelector}/`);
      if (isSeq(child)) inspectSequence(child, itemSelector);
    }
  };
  inspectMap(root);
  return {
    document,
    root,
    fields,
    values,
    maps,
    sequences,
    flows,
    insertion: fields.get("+")!.insertion,
    value: document.toJS({ maxAliasCount: 0 }) as Record<string, unknown>,
  };
}

/** Edits are applied to one base, never to shifting intermediate offsets. */
export function replaySourceByteEdits(
  base: Uint8Array,
  edits: readonly SourceByteEdit[],
): Uint8Array {
  let offset = 0;
  const chunks: Uint8Array[] = [];
  for (const edit of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (
      !Number.isSafeInteger(edit.start) ||
      !Number.isSafeInteger(edit.end) ||
      edit.start < offset ||
      edit.end < edit.start ||
      edit.end > base.length ||
      sourceHash(base.slice(edit.start, edit.end)) !== edit.oldSha256
    )
      throw new TypeError("Invalid, overlapping or stale byte edits");
    chunks.push(base.slice(offset, edit.start), edit.replacement);
    offset = edit.end;
  }
  chunks.push(base.slice(offset));
  return new Uint8Array(Buffer.concat(chunks));
}

/** Remove values and delimiter tokens independently, retaining intervening comments. */
function removeFlowEntries(
  base: Uint8Array,
  flow: FlowSyntax,
  selected: ReadonlySet<string>,
): SourceByteEdit[] {
  const edits: SourceByteEdit[] = [];
  const remove = (selector: string, span: SourceByteRange) =>
    edits.push({
      ...span,
      selector,
      oldSha256: sourceHash(base.slice(span.start, span.end)),
      replacement: new Uint8Array(),
    });
  for (const entry of flow.entries)
    if (selected.has(entry.selector)) remove(entry.selector, entry.content);
  const lastRetained = flow.entries.findLastIndex((entry) => !selected.has(entry.selector));
  for (const [index, separator] of flow.separators.entries()) {
    const entry = flow.entries[index];
    if (!selected.has(entry.selector) && (flow.trailing || index < lastRetained)) continue;
    // Without a trailing comma, deleting the tail also removes the separator
    // before it. That token belongs to the first removed entry's admitted span.
    const owner = selected.has(entry.selector) ? entry : flow.entries[index + 1];
    if (!owner || !selected.has(owner.selector)) throw new TypeError("Missing delimiter authority");
    remove(owner.selector, separator);
  }
  return edits;
}

/**
 * A value on the line after its key must be indented beyond a block-map key.
 * Block sequences may share the key's column, but flow and scalar values may not.
 */
function minimumValueIndent(maps: ReadonlyMap<string, YAMLMap>, selector: string): number {
  const token = maps.get(selector.slice(0, selector.lastIndexOf("/") + 1))?.srcToken;
  return token?.type === "block-map" ? token.indent + 2 : 0;
}

/** Render only the inserted block. Avoid aliases and keep multiline strings
 * quoted so indentation and frontmatter fences cannot change their meaning. */
export function yamlBlock(value: unknown, eol = "\n", indent = ""): string {
  const block = stringify(value, {
    aliasDuplicateObjects: false,
    blockQuote: false,
    doubleQuotedAsJSON: true,
    lineWidth: 0,
    singleQuote: false,
  });
  return indent + block.slice(0, -1).replaceAll("\n", eol + indent) + eol;
}

function yamlFields(entries: [string, unknown][], eol: string, indent = ""): string {
  return yamlBlock(
    Object.fromEntries(
      entries.map(([selector, value]) => [
        decodeURIComponent(selector.slice(selector.lastIndexOf("/") + 1)),
        value,
      ]),
    ),
    eol,
    indent,
  );
}

/** Stable record edits keep every unselected sequence item and surrounding syntax. */
export function patchSourceSequence(
  raw: string,
  selector: string,
  additions: readonly unknown[],
  removeSelectors: readonly string[],
  json = false,
): SourceByteEdit[] {
  const syntax = inspectSourceSyntax(raw, json);
  const sequence = syntax.sequences.get(selector);
  if (!sequence?.range) throw new TypeError("Expected an inspected sequence");
  const base = encodeSource(raw);
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const selected = new Set(removeSelectors);
  const entries = [...syntax.fields.values()].filter(
    (field) =>
      field.selector.startsWith(`${selector}/`) &&
      !field.selector.slice(selector.length + 1).includes("/") &&
      field.value,
  );
  const edits: SourceByteEdit[] = [];
  if ([...selected].some((selector) => !entries.some((entry) => entry.selector === selector)))
    throw new TypeError("Unknown sequence record");
  const flow = syntax.flows.get(selector);
  if (flow && flow.entries.length !== sequence.items.length)
    throw new TypeError("Ambiguous flow sequence identity");
  if (flow) edits.push(...removeFlowEntries(base, flow, selected));
  else
    for (let index = 0; index < entries.length; index++) {
      if (!selected.has(entries[index].selector)) continue;
      const first = index;
      const selectors = [entries[index].selector];
      while (index + 1 < entries.length && selected.has(entries[index + 1].selector))
        selectors.push(entries[++index].selector);
      const start = entries[first].entry!.start;
      const end = entries[index].entry!.end;
      let replacement: Uint8Array = new Uint8Array();
      if (first === 0 && index === entries.length - 1 && !additions.length) {
        // A block sequence may sit at its parent key's column. Its replacement
        // stays inside the removed items, so indent the empty flow value instead.
        const itemIndent = decodeSource(base.slice(start)).match(/^ */)![0].length;
        replacement = encodeSource(
          `${" ".repeat(Math.max(itemIndent, minimumValueIndent(syntax.maps, selector)))}[]${eol}`,
        );
      }
      edits.push({
        start,
        end,
        selector: selectors.join(","),
        oldSha256: sourceHash(base.slice(start, end)),
        replacement,
      });
    }
  if (additions.length) {
    const insertion = syntax.fields.get(`${selector}/+`)!.insertion;
    const retained = entries.length - selected.size;
    let text: string;
    if (flow)
      text = `${flow.padding}${retained > 0 && !flow.trailing ? "," : ""}${additions.map((value) => JSON.stringify(value)).join(",")}${flow.trailing ? "," : ""}`;
    else {
      const firstStart = entries[0]?.entry?.start;
      if (firstStart === undefined)
        throw new TypeError("Empty block sequence has no insertion anchor");
      const characterStart = decodeSource(base.slice(0, firstStart)).length;
      const line = raw.slice(characterStart).split(/\r?\n/, 1)[0];
      const indent = line.match(/^ */)![0];
      text = `${base[insertion - 1] === 10 ? "" : eol}${yamlBlock(additions, eol, indent)}`;
    }
    edits.push({
      start: insertion,
      end: insertion,
      selector: `${selector}/+`,
      oldSha256: sourceHash(new Uint8Array()),
      replacement: encodeSource(text),
    });
  }
  return edits;
}

/** Existing scalar/collection values change in place; untouched syntax stays exact. */
export function patchSourceFields(
  raw: string,
  updates: Readonly<Record<string, unknown>>,
  json = false,
  eol = raw.includes("\r\n") ? "\r\n" : "\n",
): { bytes: Uint8Array; edits: SourceByteEdit[] } {
  const syntax = inspectSourceSyntax(raw, json);
  const base = encodeSource(raw);
  const edits: SourceByteEdit[] = [];
  const additions = new Map<string, Array<[string, unknown]>>();
  const removals = new Set<string>();
  for (const [selector, value] of Object.entries(updates)) {
    const field = syntax.fields.get(selector);
    if (field) {
      if (JSON.stringify(syntax.values.get(selector)) === JSON.stringify(value)) continue;
      const span = value === undefined ? field.entry : field.value;
      if (!span) throw new TypeError("Missing field range");
      const prefix = selector.slice(0, selector.lastIndexOf("/") + 1);
      if (value === undefined && syntax.maps.get(prefix)?.flow) {
        removals.add(selector);
        continue;
      }
      const trailingNewline = value !== undefined && base[span.end - 1] === 10 ? eol : "";
      // A compact mapping starts after a sequence dash owned by its parent.
      // Retain a line break so the next sibling keeps its original indentation.
      const lineStart = span.start === 0 ? 0 : base.lastIndexOf(10, span.start - 1) + 1;
      const linePrefix = decodeSource(base.slice(lineStart, span.start));
      const keepItemLine =
        value === undefined && base[span.end - 1] === 10 && /^[ \t]*(?:-[ \t]+)+$/.test(linePrefix);
      let lead = "";
      let trail = "";
      let rendered = JSON.stringify(value);
      if (value !== undefined && !json) {
        if (span.start === span.end) {
          // An empty value has no bytes of its own. Separate the new value from
          // its key indicator and from a following comment.
          if (span.start > 0 && ![9, 10, 13, 32].includes(base[span.start - 1])) lead = " ";
          if (base[span.end] === 0x23) trail = " ";
        } else if (/^ *(?:- +)*$/.test(linePrefix)) {
          const collection = syntax.sequences.get(selector) ?? syntax.maps.get(`${selector}/`);
          const block =
            collection && !collection.flow && value !== null && typeof value === "object";
          // Only a nonempty block sequence may start at its key's column.
          const minimum =
            block && Array.isArray(value) && value.length
              ? 0
              : minimumValueIndent(syntax.maps, selector);
          const column = Math.max(linePrefix.length, minimum);
          lead = " ".repeat(column - linePrefix.length);
          if (block) {
            // The first line's indentation (and any sequence dash) precedes the span.
            rendered = yamlBlock(value, eol, " ".repeat(column)).slice(column, -eol.length);
          }
        }
      }
      edits.push({
        ...span,
        selector,
        oldSha256: sourceHash(base.slice(span.start, span.end)),
        replacement:
          value === undefined
            ? keepItemLine
              ? encodeSource(eol)
              : new Uint8Array()
            : encodeSource(lead + rendered + trail + trailingNewline),
      });
    } else if (value !== undefined) {
      const prefix = selector.slice(0, selector.lastIndexOf("/") + 1);
      if (!syntax.maps.has(prefix)) throw new TypeError("Nested insertion needs an existing map");
      const entries = additions.get(prefix) ?? [];
      entries.push([selector, value]);
      additions.set(prefix, entries);
    }
  }
  for (const [prefix, map] of syntax.maps) {
    const pairs = map.items;
    if (!map.flow) {
      const selectors = pairs.map((pair) =>
        isScalar(pair.key) ? `${prefix}${encodeURIComponent(String(pair.key.value))}` : "",
      );
      if (
        selectors.length > 0 &&
        !additions.has(prefix) &&
        selectors.every(
          (selector) => Object.hasOwn(updates, selector) && updates[selector] === undefined,
        )
      ) {
        // Removing every entry must retain the map's empty value, not turn it into null.
        // Keep the replacement within the first admitted entry, including its indentation.
        const first = edits.find((edit) => edit.selector === selectors[0])!;
        const indent = decodeSource(base.slice(first.start, first.end)).match(/^[ \t]*/)![0];
        first.replacement = encodeSource(`${indent}{}${eol}`);
      }
      continue;
    }
    edits.push(...removeFlowEntries(base, syntax.flows.get(prefix)!, removals));
  }
  // Nested maps can end at the same offset as their parent: the deepest insertion goes first,
  // so that its keys stay inside their own map.
  const depth = (prefix: string) => prefix.split("/").length;
  const insertions = [...additions].sort(([left], [right]) => depth(right) - depth(left));
  const blockInsertions = new Set<number>();
  for (const [prefix, entries] of insertions) {
    const map = syntax.maps.get(prefix)!;
    const offset = syntax.fields.get(`${prefix}+`)!.insertion;
    let text: string;
    if (map.flow) {
      const retained = map.items.filter(
        (pair) =>
          isScalar(pair.key) &&
          !removals.has(`${prefix}${encodeURIComponent(String(pair.key.value))}`),
      );
      const flow = syntax.flows.get(prefix)!;
      text = `${flow.padding}${retained.length && !flow.trailing ? "," : ""}${entries.map(([selector, value]) => `${JSON.stringify(decodeURIComponent(selector.slice(prefix.length)))}:${JSON.stringify(value)}`).join(",")}${flow.trailing ? "," : ""}`;
    } else {
      // The key's scalar column may include tags or an explicit-key indicator.
      // The mapping token retains the actual indentation, including sequence items.
      const token = map.srcToken;
      if (token?.type !== "block-map") throw new TypeError("Missing block-map syntax");
      const indent = " ".repeat(token.indent);
      // An earlier insertion at this offset already ends with a line break.
      const startsLine = offset === 0 || base[offset - 1] === 10 || blockInsertions.has(offset);
      blockInsertions.add(offset);
      text = `${startsLine ? "" : eol}${yamlFields(entries, eol, indent)}`;
    }
    // One anchor edit carries all inserted keys; the caller must admit every selector.
    edits.push({
      start: offset,
      end: offset,
      selector: entries.map(([key]) => key).join(","),
      oldSha256: sourceHash(new Uint8Array()),
      replacement: encodeSource(text),
    });
  }
  const bytes = replaySourceByteEdits(base, edits);
  inspectSourceSyntax(decodeSource(bytes), json);
  return { bytes, edits };
}
