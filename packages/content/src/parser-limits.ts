import type { Code, Extension, Point, TokenizeContext, Tokenizer } from "micromark-util-types";
import { CONTENT_LIMITS, ContentLimitError } from "./limits.js";

/** Events a construct starting at a guarded break can add on its own line. */
const CONSTRUCT_EVENTS = 64;
/** Events a construct can add for each line ending it consumes (line ending, prefix, data). */
const LINE_EVENTS = 8;
/** Events a resolved delimiter match adds (sequence, text and group tokens). */
const MATCH_EVENTS = 8;
/** Scanning code spans, inline HTML and link titles advances one state per character, unlike event walks and splices. */
const SCAN_WEIGHT = 16;
/** Label resolution copies and re-resolves the label's events: at most a few per character. */
const LABEL_WEIGHT = 32;
/** Reference labels are at most 999 characters, plus their brackets. */
const REFERENCE_EXTENT = 1_003;
/** Footnote lookups serialize and normalize the label: a few operations per character. */
const SERIALIZE_WEIGHT = 4;
/** Merging a data run moves the events after it in one shift, cheaper than a walk. */
const MERGE_DIVISOR = 4;
const BLANK_LINE = /^[ \t]*$/u;
/** Flow that a lazy line cannot continue: headings, fences, HTML, breaks, tables, code. */
const BLOCK_START = /^(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|<|(?:[-*_][ \t]*){3,}$|\|)/u;
const QUOTE_MARKER = /^ {0,3}>[ \t]?/u;
const ITEM_MARKER = /^ {0,3}(?:[-*+]|[0-9]{1,9}[.)])(?:[ \t]+|$)/u;
/** A GFM footnote definition, a container like a list item. */
const FOOTNOTE_MARKER = /^ {0,3}\[\^[^\]\s]{1,999}\]:[ \t]?/u;
/** A thematic break such as `* * *` is not a list item, though it starts like one. */
const THEMATIC_BREAK = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/u;
const startsItem = (text: string) => ITEM_MARKER.test(text) && !THEMATIC_BREAK.test(text);

/** One-based line access into the source. */
function sourceLines(source: string) {
  const lines = source.split(/\r\n?|\n/);
  return { text: (line: number) => lines[line - 1] ?? "" };
}

const leadingSpaces = (text: string) => text.length - text.trimStart().length;

function expandTabs(text: string): string {
  let expanded = "";
  for (const character of text)
    expanded += character === "\t" ? " ".repeat(4 - (expanded.length % 4)) : character;
  return expanded;
}

/**
 * Follow block quotes and list items line by line, as the CommonMark document parser opens
 * and continues them, to tell when micromark rewrites its event list. Columns count tabs as
 * one character: the model only estimates parser work and never decides the parse.
 */
function containerModel() {
  type Open = { quote: true } | { quote: false; content: number };
  let stack: Open[] = [];
  /** Lines of the paragraph a lazy line would continue; 0 after a blank line or a block. */
  let paragraph = 0;
  const open = (rest: string, column: number) => {
    // Markers that are only text, such as `2. 2. 2.` inside a paragraph, would grow the model
    // without limit. Real containers this deep are refused by the depth limit.
    while (stack.length < CONTENT_LIMITS.treeDepth) {
      const quote = QUOTE_MARKER.exec(rest);
      if (quote) {
        stack.push({ quote: true });
        column += quote[0].length;
        rest = rest.slice(quote[0].length);
        continue;
      }
      const footnote = FOOTNOTE_MARKER.exec(rest);
      if (footnote) {
        // A footnote definition continues on lines indented four columns past its start.
        stack.push({ quote: false, content: column + leadingSpaces(rest) + 4 });
        column += footnote[0].length;
        rest = rest.slice(footnote[0].length);
        continue;
      }
      const item = startsItem(rest) ? ITEM_MARKER.exec(rest) : null;
      // An empty marker line opens an item too (`-` alone, its content on the next lines). A
      // setext underline looks the same; modelling it as an item only over-approximates.
      if (!item) return rest;
      column += item[0].length;
      stack.push({ quote: false, content: column });
      rest = rest.slice(item[0].length);
    }
    return rest;
  };
  return {
    /** A line of fenced code, block HTML or frontmatter, where no container opens, closes or is lazy. */
    concrete() {
      paragraph = 0;
    },
    line(authored: string, lazy: boolean): { rewrite: boolean; walk: number } {
      // Tabs advance to the next multiple of four columns, as CommonMark counts indentation.
      const text = authored.includes("\t") ? expandTabs(authored) : authored;
      const blank = BLANK_LINE.test(text);
      let rest = text;
      let column = 0;
      let continued = 0;
      let sibling = false;
      for (; continued < stack.length; continued++) {
        const container = stack[continued];
        if (container.quote) {
          const marker = QUOTE_MARKER.exec(rest);
          if (!marker) break;
          column += marker[0].length;
          rest = rest.slice(marker[0].length);
          continue;
        }
        if (blank) continue;
        const indent = leadingSpaces(rest);
        if (column + indent >= container.content) {
          const skip = container.content - column;
          column += skip;
          rest = rest.slice(skip);
          continue;
        }
        // A new item of the same list continues it, closing what was nested in the item.
        sibling = startsItem(rest);
        break;
      }
      const nested = stack.length - continued - 1;
      const previous = paragraph;
      let rewrite = false;
      let walk = 0;
      if (sibling) {
        rewrite = nested > 0;
        stack = stack.slice(0, continued);
        rest = open(rest, column);
      } else if (continued < stack.length && !blank && lazy) {
        // A lazy line keeps the containers when it continues the open paragraph.
        if (previous > 0 && !BLOCK_START.test(rest.trimStart())) walk = previous;
        else rewrite = true;
        if (rewrite) stack = stack.slice(0, continued);
      } else {
        // A blank line that ends a block quote is lazy and moves its exits back as well.
        if (continued < stack.length && lazy) rewrite = true;
        stack = stack.slice(0, continued);
        if (!blank) rest = open(rest, column);
      }
      const content = rest.trimStart();
      paragraph = walk
        ? previous + 1
        : blank || BLANK_LINE.test(content) || BLOCK_START.test(content) || leadingSpaces(rest) >= 4
          ? 0
          : sibling || continued < stack.length
            ? 1
            : paragraph + 1;
      return { rewrite, walk };
    },
  };
}

/** Tokens that end the GFM footnote tokenizer's backward search for a `![`. */
const FOOTNOTE_STOPS = new Set([
  "gfmFootnoteCall",
  "image",
  "label",
  "labelImage",
  "labelLink",
  "link",
]);

/**
 * Every text construct code known to the Topik grammar: CommonMark, GFM
 * strikethrough, footnotes and task lists, tags and heading IDs. Each is
 * already a break, so guarding it does not change how data is split. A guard
 * runs before every construct that can add events to a text context.
 */
const GUARDED_CODES = [-5, -4, -3, 33, 38, 42, 60, 91, 92, 93, 95, 123, 126];

interface TextState {
  /** Matches that delimiter runs may make as closers, each walking and splicing every event. */
  closers: number;
  /** Sizes of the `*` and `_` runs that can open and are not used up, in order. */
  openers: { [code: number]: number[] };
  /** Runs of adjacent data tokens, each merged by splicing the event list. */
  merges: number;
  /** Footnote search cursor: events scanned, the last of them and the latest stop. */
  scanned: number;
  last: unknown;
  stop: number;
  /** Events tokenized by the latest guarded break. */
  events: number;
  /** Extent of the construct starting at that break, which may add unseen lines. */
  from: number;
  to: number;
  charged: number;
  /** The latest construct that scans for a closer, charged once its scan is over. */
  scan?: { from: Point; length: number };
}

const whitespace = (code: Code) =>
  code === null || code < 0 || /\s/.test(String.fromCharCode(code));
const alphanumeric = (code: number) =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

/** micromark's classes around a delimiter run: whitespace, punctuation and others. */
const classify = (code: Code) =>
  // micromark turns NUL into a replacement character, which counts as punctuation.
  code === 0
    ? "mark"
    : whitespace(code)
      ? "space"
      : /[\p{P}\p{S}]/u.test(String.fromCharCode(code!))
        ? "mark"
        : "text";

/**
 * Match a `*` or `_` run against the open runs before it, as micromark will, and return the
 * matches to charge beyond the first. A match uses two markers of each run, or one when either
 * has only one left. Up to two matches of a run of at most four, as in `***a***`, are ordinary and cost no extra.
 */
function extraMatches(
  openers: number[],
  size: number,
  code: number,
  previous: Code,
  next: Code,
): number {
  const before = classify(previous);
  const after = classify(next);
  // GFM registers the tilde as a marker that emphasis may open before and close after.
  let open = after === "text" || (after === "mark" && before !== "text") || next === 126;
  let close = before === "text" || (before === "mark" && after !== "text") || previous === 126;
  if (code === 95)
    [open, close] = [open && (before !== "text" || !close), close && (after !== "text" || !open)];
  let left = size;
  let matches = 0;
  while (close && left > 0 && openers.length > 0) {
    const opener = openers.at(-1)!;
    const use = opener > 1 && left > 1 ? 2 : 1;
    left -= use;
    if (opener === use) openers.pop();
    else openers[openers.length - 1] = opener - use;
    matches++;
  }
  if (open && left > 0) openers.push(left);
  return Math.max(0, matches - (size > 4 ? 1 : 2));
}

/** Attempts may derive contexts from a tokenizer; resolve the tokenizer itself. */
function tokenizerOf(context: TokenizeContext): TokenizeContext {
  while (!Object.hasOwn(context, "sliceStream")) context = Object.getPrototypeOf(context);
  return context;
}

/** Characters the tokenizer holds from `from` on, up to `limit`. */
function loadedLength(context: TokenizeContext, from: Point, limit: number): number {
  let length = 0;
  // Every chunk holds at least one character, so this many chunks are enough.
  const end = { ...from, _index: from._index + limit + 1, _bufferIndex: -1 };
  for (const chunk of context.sliceStream({ start: from, end })) {
    length += typeof chunk === "string" ? chunk.length : 1;
    if (length >= limit) return limit;
  }
  return length;
}

/** Index of the first value at or after `offset`, so arrays double as cursors. */
function lowerBound(values: readonly number[], offset: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle] < offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** What ends the inline HTML at `offset` that is not a tag; `undefined` for anything else. */
function htmlCloser(source: string, offset: number): string | undefined {
  if (source.startsWith("<?", offset)) return "?>";
  if (source.startsWith("<!--", offset)) return "-->";
  if (source.startsWith("<![CDATA[", offset)) return "]]>";
  return /^<![A-Za-z]/.test(source.slice(offset, offset + 3)) ? ">" : undefined;
}

/** What Markdown counts as whitespace; anything else, such as a no-break space, is content. */
const blank = (code: number) => code === 32 || code === 9 || code === 10 || code === 13;

/**
 * End of an inline HTML tag at `offset`, whose quoted values may hold `>`; `offset` when there is
 * none. Outside a value a `<` ends the attempt, so at most three attempts read the same
 * character and none is charged.
 */
function tagEnd(source: string, offset: number, limit: number): number {
  if (!/^<\/?[A-Za-z]/.test(source.slice(offset, offset + 3))) return offset;
  let quote = 0;
  /** After the `=` before a value, or inside a value without quotes. */
  let value: "start" | "unquoted" | undefined;
  for (let index = offset + 1; index < limit; index++) {
    const code = source.charCodeAt(index);
    if (quote) {
      if (code === quote) quote = 0;
    } else if (code === 60) return offset;
    else if (code === 62) return index + 1;
    else if (blank(code)) {
      if (value === "unquoted") value = undefined;
    } else if (value === "start" && (code === 34 || code === 39)) {
      quote = code;
      value = undefined;
    } else if (value) value = "unquoted";
    else if (code === 61) value = "start";
    else if (!/[A-Za-z0-9_.:/-]/.test(source[index])) return offset;
  }
  return offset;
}

/**
 * Whether the resource whose `(` is at `offset` reaches a parenthesized title, which micromark
 * then scans for. Anything else after the destination ends the attempt there.
 */
function opensTitle(source: string, offset: number): boolean {
  let index = offset + 1;
  const skip = () => {
    const start = index;
    while (index < source.length && blank(source.charCodeAt(index))) index++;
    return source.slice(start, index);
  };
  // A container prefix may follow a line ending, so the destination cannot be told apart.
  if (/[\r\n]/.test(skip())) return true;
  if (source[index] === "<") {
    for (index++; index < source.length && source[index] !== ">"; index++) {
      if (/[<\r\n]/.test(source[index])) return false;
      if (source[index] === "\\" && /[<>\\]/.test(source[index + 1] ?? "")) index++;
    }
    index++;
  } else {
    // micromark gives up at 32 nested parentheses.
    let depth = 0;
    for (; index < source.length; index++) {
      const code = source.charCodeAt(index);
      if (blank(code)) break;
      if (code === 92) {
        if (/[()\\]/.test(source[index + 1] ?? "")) index++;
      } else if (code === 40 && ++depth > 32) return false;
      else if (code === 41 && depth-- === 0) return false;
    }
    if (depth > 0) return false;
  }
  const between = skip();
  if (/[\r\n]/.test(between)) while (source[index] === ">" || source[index] === " ") index++;
  return between !== "" && source[index] === "(";
}

const PARAGRAPH_END =
  /^(?:[ \t]*$| {0,3}(?:#{1,6}(?:[ \t]|$)|~{3}|`{3,}[^`]*$|(?:[-+*]|1[.)])[ \t]+[^ \t]))/;

/** Source positions the guard consults, built once per document on first use. */
function sourceIndex(source: string) {
  let lineEndings: number[] | undefined;
  let terminators: number[] | undefined;
  const closers = new Map<string, number[]>();
  let codeRuns: Map<number, number[]> | undefined;

  function lines() {
    if (lineEndings) return lineEndings;
    lineEndings = [];
    terminators = [];
    // Blank lines, ATX headings, code fences and list items with content that may
    // interrupt a paragraph (up to three spaces of indentation) end every
    // paragraph: none can be lazy paragraph continuation text.
    const pattern = /\r\n?|\n/g;
    let start = 0;
    for (let match = pattern.exec(source); ; match = pattern.exec(source)) {
      const end = match ? match.index : source.length;
      if (PARAGRAPH_END.test(source.slice(start, end))) terminators.push(start);
      if (!match) break;
      lineEndings.push(match.index);
      start = match.index + match[0].length;
    }
    return lineEndings;
  }

  return {
    /** Line endings in [from, to): each may add events inside a multi-line construct. */
    lineEndings(from: number, to: number): number {
      const values = lines();
      return lowerBound(values, to) - lowerBound(values, from);
    },
    /** Upper bound for the end of the paragraph containing `offset`. */
    paragraphEnd(offset: number): number {
      lines();
      return terminators![lowerBound(terminators!, offset + 1)] ?? source.length;
    },
    /** End of the first `closer` at or after `offset`, if any; a `)` may be escaped. */
    closerEnd(closer: string, offset: number): number | undefined {
      let ends = closers.get(closer);
      if (!ends) {
        ends = [];
        if (closer === ")") {
          for (let index = 0; index < source.length; index++) {
            const code = source.charCodeAt(index);
            if (code === 92) index++;
            else if (code === 41) ends.push(index + 1);
          }
        } else {
          for (let at = source.indexOf(closer); at >= 0; at = source.indexOf(closer, at + 1))
            ends.push(at + closer.length);
        }
        closers.set(closer, ends);
      }
      return ends[lowerBound(ends, offset + closer.length)];
    },
    /** A code span can only close at the next maximal backtick run of the same size. */
    codeSpanEnd(offset: number, size: number): number {
      if (!codeRuns) {
        codeRuns = new Map();
        for (let index = source.indexOf("`"); index >= 0;) {
          let end = index + 1;
          while (source.charCodeAt(end) === 96) end++;
          const starts = codeRuns.get(end - index) ?? [];
          starts.push(index);
          codeRuns.set(end - index, starts);
          index = source.indexOf("`", end);
        }
      }
      const starts = codeRuns.get(size) ?? [];
      const next = starts[lowerBound(starts, offset + size)];
      return next === undefined ? source.length : next + size;
    },
  };
}

// Events between saved container depths: a rewrite rescans at most this many plus the rewritten tail.
const CONTAINER_CHECKPOINT = 64;

interface ContainerCheckpoint {
  index: number;
  last: unknown;
  depth: number;
}

/**
 * Refuse expensive inline syntax before micromark resolves it.
 *
 * Linear syntax is free: ordinary prose, intraword underscores, matched code
 * spans and links never exhaust the budget. The guard charges the work that
 * can grow superlinearly within one paragraph (text context):
 *
 * - Attention and strikethrough resolution walk back from every possible
 *   closing delimiter run and splice the event list on each match, so every
 *   closer costs up to the final number of events in its paragraph.
 * - A code-span attempt scans to its closing run or the end of the paragraph, and so do
 *   inline HTML other than tags and a parenthesized link title.
 * - A label end serializes the label back to its unbalanced opening bracket.
 * - The GFM footnote tokenizer walks back from every label end to the latest
 *   label, link or image token, then may serialize from a balanced `![`.
 * - Brackets and escapes that end up as text split data into runs, and text
 *   resolution merges each run by splicing the event list.
 *
 * Event counts are read at every guarded break. Only the construct starting
 * at the latest break can add events unseen by the guard, so its extent is
 * charged in advance; once a later paragraph starts, the finished paragraph
 * keeps only the charge for its actual events. `CONTENT_LIMITS.parserSteps`
 * bounds the document total.
 */
export function parserLimitSyntax(source: string): Extension {
  let work = 0;
  const index = sourceIndex(source);
  const texts = new WeakMap<TokenizeContext, TextState>();
  const containers = new WeakMap<TokenizeContext, ContainerCheckpoint[]>();
  // Text contexts are tokenized and resolved one at a time, in document order.
  let active: TextState | undefined;
  const cost = (state: TextState, to: number) => {
    const events =
      state.events +
      CONSTRUCT_EVENTS +
      LINE_EVENTS * (to > state.from ? index.lineEndings(state.from, to) : 0);
    return (
      state.closers * (events + MATCH_EVENTS * state.closers) +
      Math.ceil((state.merges * events) / MERGE_DIVISOR)
    );
  };
  const spend = (amount: number) => {
    work += amount;
    if (work > CONTENT_LIMITS.parserSteps)
      throw new ContentLimitError(
        `Content exceeds the parser step limit of ${CONTENT_LIMITS.parserSteps}`,
      );
  };
  const guard: Tokenizer = function (_effects, _ok, nok) {
    return (code) => {
      const offset = this.now().offset;
      const context = tokenizerOf(this);
      let state = texts.get(context);
      if (!state)
        texts.set(
          context,
          (state = {
            closers: 0,
            openers: { 42: [], 95: [] },
            merges: 0,
            scanned: 0,
            last: undefined,
            stop: -1,
            events: 0,
            from: offset,
            to: offset,
            charged: 0,
          }),
        );
      // micromark has made the scan by now, and has loaded all the text it read: charge up to
      // the closer or the end of that text. Reading ahead instead would shift positions. Each
      // text leaves at most its last scan uncharged.
      if (state.scan) {
        const { from, length } = state.scan;
        state.scan = undefined;
        spend(SCAN_WEIGHT * loadedLength(context, from, length));
      }
      const events = this.events;
      if (active !== state) {
        // The previous paragraph has been resolved and ends before this one
        // starts: keep only the lines its final construct actually covered.
        const start = events[0]?.[1].start.offset ?? offset;
        if (active?.charged) {
          const actual = cost(active, Math.min(active.to, start));
          if (actual < active.charged) {
            work -= active.charged - actual;
            active.charged = actual;
          }
        }
        active = state;
      }
      // Only the text initializer adds data, and only for a break that no
      // construct took, so at most one data token is new since the last break.
      // Count a run when it reaches a second token.
      const length = events.length;
      if (
        length >= 4 &&
        events[length - 1][1].type === "data" &&
        events[length - 3][1].type === "data" &&
        (length === 4 || events[length - 5][1].type !== "data")
      )
        state.merges++;
      let end = offset;
      if (code === 96) {
        // Code payloads remain opaque: only the attempt's scan is charged.
        let size = 1;
        while (source.charCodeAt(offset + size) === 96) size++;
        end = Math.min(index.codeSpanEnd(offset, size), index.paragraphEnd(offset));
        spend(SCAN_WEIGHT * (end - offset));
      } else if (code === 60) {
        const limit = index.paragraphEnd(offset);
        const closer = htmlCloser(source, offset);
        if (closer === undefined) end = tagEnd(source, offset, limit);
        else {
          // `<!-->` is a complete comment, so its closer may start right after `<!`.
          const close = index.closerEnd(closer, offset + 2);
          state.scan = { from: this.now(), length: (close ?? source.length) - offset };
          // Without a closer the construct fails and adds nothing.
          if (close !== undefined) end = Math.min(close, limit);
        }
      } else if (code === 93) {
        const starts = this._labelStarts;
        let open = starts ? starts.length - 1 : -1;
        while (open >= 0 && starts![open]._balanced) open--;
        if (open >= 0) spend(LABEL_WEIGHT * (offset - starts![open].end.offset));
        // The footnote call tokenizer repeats this backward walk after every
        // failed label end, so charge the walk it is about to make.
        // Resolved links splice the tail, so resume only from an intact event.
        let stop = length;
        if (state.scanned && state.scanned <= length && events[state.scanned - 1] === state.last) {
          stop = state.stop;
          for (let event = state.scanned; event < length; event++)
            if (FOOTNOTE_STOPS.has(events[event][1].type)) stop = event;
        } else while (--stop >= 0 && !FOOTNOTE_STOPS.has(events[stop][1].type)) continue;
        state.scanned = length;
        state.last = events[length - 1];
        state.stop = stop;
        spend(length - stop);
        const token = events[stop]?.[1];
        if (token?.type === "labelImage" && token._balanced)
          spend(SERIALIZE_WEIGHT * (offset - token.end.offset));
        if (source.charCodeAt(offset + 1) === 40) {
          // Resource titles may span lines up to the end of the paragraph. A quoted title ends at
          // the quote that opens the next one, but `(` does not end a parenthesized title.
          end = index.paragraphEnd(offset);
          if (open >= 0 && opensTitle(source, offset + 1)) {
            const close = index.closerEnd(")", offset) ?? source.length;
            state.scan = { from: this.now(), length: close - offset };
          }
        } else end = offset + REFERENCE_EXTENT;
      } else if (code === 42 || code === 95 || code === 126) {
        const previous = this.previous;
        let close = !whitespace(previous);
        // GFM strikethrough only starts sequences at an unescaped first tilde.
        if (code === 126 && previous === 126 && this.events.at(-1)?.[1].type !== "characterEscape")
          close = false;
        if (code === 126) {
          if (close) state.closers++;
        } else {
          let after = offset + 1;
          while (source.charCodeAt(after) === code) after++;
          // Intraword underscores can neither open nor close emphasis.
          const intraword =
            code === 95 &&
            previous !== null &&
            alphanumeric(previous) &&
            alphanumeric(source.charCodeAt(after));
          if (close && !intraword) {
            state.closers++;
          }
          state.closers += extraMatches(
            state.openers[code],
            after - offset,
            code,
            previous,
            after < source.length ? source.charCodeAt(after) : null,
          );
        }
      }
      state.events = length;
      state.from = offset;
      state.to = end;
      const target = state.closers || state.merges ? cost(state, end) : 0;
      if (target > state.charged) {
        spend(target - state.charged);
        state.charged = target;
      }
      return nok(code);
    };
  };
  const containerGuard: Tokenizer = function (_effects, _ok, nok) {
    return (code) => {
      const events = this.events;
      let checkpoints = containers.get(this);
      if (!checkpoints)
        containers.set(this, (checkpoints = [{ index: 0, last: undefined, depth: 0 }]));
      // micromark rewrites the tail of the event list as containers close, and speculative
      // constructs rewind it. Resume from the newest checkpoint whose event still occupies its
      // slot, so a rewrite costs a rescan of the tail rather than of the whole list.
      while (checkpoints.length > 1) {
        const { index, last } = checkpoints.at(-1)!;
        if (index <= events.length && events[index - 1] === last) break;
        checkpoints.pop();
      }
      let { index, depth } = checkpoints.at(-1)!;
      for (; index < events.length; index++) {
        const [action, token] = events[index];
        const weight =
          token.type === "blockQuote"
            ? 1
            : token.type === "listOrdered" || token.type === "listUnordered"
              ? 2
              : 0;
        depth += action === "enter" ? weight : -weight;
        if ((index + 1) % CONTAINER_CHECKPOINT === 0)
          checkpoints.push({ index: index + 1, last: events[index], depth });
      }
      if (depth >= CONTENT_LIMITS.treeDepth)
        throw new ContentLimitError(
          `Content exceeds the tree depth limit of ${CONTENT_LIMITS.treeDepth}`,
        );
      return nok(code);
    };
  };
  // micromark copies the document's whole event list each time it moves container exits back
  // (a lazy line that ends containers, or a sibling list item that closes containers nested in
  // the previous item), and walks back over the open paragraph for every lazy line that
  // continues it. None of this happens in a paragraph's text: charge it as lines start.
  const lines = sourceLines(source);
  const model = containerModel();
  let seen = 0;
  let checked = 0;
  const lazyGuard: Tokenizer = function (_effects, _ok, nok) {
    return (code) => {
      const current = this.now().line;
      while (seen < current - 1) {
        const line = ++seen;
        // micromark looks for containers on every line except inside
        // fenced code, block HTML and frontmatter.
        if (line !== checked) {
          model.concrete();
          continue;
        }
        const lazy = Boolean(this.parser.lazy[line]);
        const step = model.line(lines.text(line), lazy);
        // A lazy line the model cannot place may rewrite the event list: charge it as one.
        if (step.rewrite || (lazy && !step.walk)) spend(this.events.length);
        else if (step.walk) spend(LINE_EVENTS * step.walk);
      }
      checked = current;
      return nok(code);
    };
  };
  // A setext underline (`===` or `---` under a paragraph) makes micromark resolve over, and
  // then copy, the flow's whole event list: charge that list when the line can underline.
  const setextGuard: Tokenizer = function (_effects, _ok, nok) {
    return (code) => {
      const events = this.events;
      let index = events.length;
      let paragraph = false;
      // The same test micromark's setext construct makes before it takes the line.
      while (index--) {
        const type = events[index][1].type;
        if (type !== "lineEnding" && type !== "linePrefix" && type !== "content") {
          paragraph = type === "paragraph";
          break;
        }
      }
      if (!this.parser.lazy[this.now().line] && (this.interrupt || paragraph)) spend(events.length);
      return nok(code);
    };
  };
  return {
    flow: {
      45: { tokenize: setextGuard, add: "before" },
      61: { tokenize: setextGuard, add: "before" },
    },
    document: {
      ...Object.fromEntries(
        "*+->0123456789"
          .split("")
          .map((marker) => [marker.charCodeAt(0), { tokenize: containerGuard }]),
      ),
      null: { tokenize: lazyGuard },
    },
    text: {
      ...Object.fromEntries(GUARDED_CODES.map((code) => [code, { tokenize: guard }])),
      96: {
        tokenize: guard,
        // Keep the core code-span boundary: an unescaped delimiter cannot
        // restart inside a run that already failed to find a closing match.
        previous(code) {
          return code !== 96 || this.events.at(-1)?.[1].type === "characterEscape";
        },
      },
    },
  };
}
