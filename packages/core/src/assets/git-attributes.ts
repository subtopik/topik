/**
 * Evaluates `.gitattributes` files as Git's `attr.c` does, without Git. Git works on bytes, so
 * file contents and paths are handled as `latin1` strings: one character per byte.
 */

/** `true` for `name`, `false` for `-name`, `null` for `!name` and a string for `name=value`. */
type AttributeValue = string | boolean | null;

export interface GitAttributeRule {
  /** The macro this line defines, or the pattern it applies to. */
  readonly macro?: string;
  readonly pattern: string;
  readonly states: readonly (readonly [name: string, value: AttributeValue])[];
  /** The compiled pattern, kept from its first use. */
  compiled?: ReturnType<typeof compilePattern>;
}

/** The rules of one `.gitattributes` file and the file's path relative to its directory. */
export interface GitAttributeFrame {
  readonly rules: readonly GitAttributeRule[];
  readonly path: string;
}

/** Git ignores a line of this many bytes or more. */
const MAX_LINE_BYTES = 2048;
const MACRO_PREFIX = "[attr]";
const ATTRIBUTE_NAME = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const FIELD = /[^ \t\r\n]+/g;

/**
 * The rules of one `.gitattributes` file. Git accepts macro definitions only in the file at the
 * `top` of the repository. Like Git, drops a whole line that has an invalid attribute name, a
 * negative pattern or a macro definition in the wrong place, or that is too long.
 */
export function parseGitAttributes(bytes: Uint8Array, top: boolean): GitAttributeRule[] {
  const rules: GitAttributeRule[] = [];
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  const lines = source.replace(/^\xef\xbb\xbf/, "").split("\n");
  for (const [index, line] of lines.entries()) {
    // A carriage return belongs to the line ending only before a line feed.
    const content = index < lines.length - 1 ? line.replace(/\r$/, "") : line;
    const rule = parseLine(content.split("\0", 1)[0], top);
    if (rule !== undefined) rules.push(rule);
  }
  return rules;
}

function parseLine(line: string, top: boolean): GitAttributeRule | undefined {
  if (line.length >= MAX_LINE_BYTES) return undefined;
  const text = line.replace(/^[ \t\r]+/, "");
  if (text === "" || text.startsWith("#")) return undefined;
  const quoted = text.startsWith('"') ? unquote(text) : undefined;
  let pattern = quoted?.value ?? text.split(/[ \t\r]/, 1)[0];
  const rest = text.slice(quoted?.end ?? pattern.length);
  let macro: string | undefined;
  if (pattern.length > MACRO_PREFIX.length && pattern.startsWith(MACRO_PREFIX)) {
    if (!top) return undefined;
    // Only a quoted name can hold the blanks and NUL that end it here.
    macro = /^[ \t\r\n]*([^ \t\r\n\0]*)/.exec(pattern.slice(MACRO_PREFIX.length))![1];
    if (!ATTRIBUTE_NAME.test(macro)) return undefined;
  }
  const states: [string, AttributeValue][] = [];
  for (const [field] of rest.matchAll(FIELD)) {
    const prefixed = field.startsWith("-") || field.startsWith("!");
    const equals = field.indexOf("=");
    const name = field.slice(prefixed ? 1 : 0, equals === -1 ? undefined : equals);
    if (!ATTRIBUTE_NAME.test(name) || name.startsWith("builtin_")) return undefined;
    states.push([
      name,
      prefixed ? (field[0] === "-" ? false : null) : equals === -1 || field.slice(equals + 1),
    ]);
  }
  pattern = pattern.split("\0", 1)[0];
  if (macro === undefined && pattern.startsWith("!")) return undefined;
  return { macro, pattern, states };
}

const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  a: "\x07",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};

/** Decode a C-style quoted string; `undefined` when malformed, which Git then reads literally. */
function unquote(text: string): { value: string; end: number } | undefined {
  let value = "";
  for (let index = 1; index < text.length; index++) {
    const character = text[index];
    if (character === '"') return { value, end: index + 1 };
    if (character !== "\\") {
      value += character;
      continue;
    }
    const next = text[++index];
    const octal = /^[0-3][0-7]{2}/.exec(text.slice(index, index + 3))?.[0];
    if (octal !== undefined) {
      value += String.fromCharCode(Number.parseInt(octal, 8));
      index += 2;
    } else if (next !== undefined && Object.hasOwn(ESCAPES, next)) value += ESCAPES[next];
    else return undefined;
  }
  return undefined;
}

/** The macro Git defines itself. It matters where a file makes one of its attributes a macro. */
const BINARY_MACRO: GitAttributeRule = {
  macro: "binary",
  pattern: "",
  states: [
    ["diff", false],
    ["merge", false],
    ["text", false],
  ],
};

const FILTER_ATTRIBUTES = ["filter", "working-tree-encoding"];

/**
 * Whether attributes make Git store other bytes than the worktree holds. `frames` run from the
 * top of the repository down. As in Git, the deepest file and its last line decide first, and a
 * macro gives values only where it is set, and only to attributes that have none yet.
 */
export function hasGitContentFilter(frames: readonly GitAttributeFrame[]): boolean {
  const macros = new Map([["binary", BINARY_MACRO]]);
  for (const { rules } of frames)
    for (const rule of rules) if (rule.macro !== undefined) macros.set(rule.macro, rule);
  const relevant = (name: string) => FILTER_ATTRIBUTES.includes(name) || macros.has(name);
  const values = new Map<string, AttributeValue>();
  for (const { rules, path } of frames.toReversed()) {
    const bytes = Buffer.from(path, "utf8");
    const name = bytes.subarray(bytes.lastIndexOf(SLASH) + 1);
    for (let index = rules.length - 1; index >= 0; index--) {
      const rule = rules[index];
      if (rule.macro !== undefined || !rule.states.some(([state]) => relevant(state))) continue;
      if (!patternMatches(rule, bytes, name)) continue;
      // An explicit stack, because a chain of macros can be as long as the file.
      const pending = [{ states: rule.states, index: rule.states.length }];
      for (let current = pending.at(-1); current; current = pending.at(-1)) {
        if (current.index === 0) {
          pending.pop();
          continue;
        }
        const [state, value] = current.states[--current.index];
        if (values.has(state) || !relevant(state)) continue;
        values.set(state, value);
        const macro = value === true ? macros.get(state) : undefined;
        if (macro) pending.push({ states: macro.states, index: macro.states.length });
      }
      if (FILTER_ATTRIBUTES.every((attribute) => values.has(attribute))) break;
    }
  }
  return FILTER_ATTRIBUTES.some((attribute) => {
    const value = values.get(attribute);
    return value !== undefined && value !== null && value !== false;
  });
}

function patternMatches(rule: GitAttributeRule, path: Uint8Array, name: Uint8Array): boolean {
  // A pattern that ends with a slash matches only directories.
  if (rule.pattern === "" || rule.pattern.endsWith("/")) return false;
  rule.compiled ??= compilePattern(rule.pattern);
  const { tokens, wholePath } = rule.compiled;
  return tokens !== undefined && matchGlob(tokens, wholePath ? path : name);
}

/**
 * Tokens of a Git attribute pattern, matched byte by byte as Git's `wildmatch` does: a pattern
 * without a slash is compared with the file name, any other with the whole path.
 */
function compilePattern(pattern: string): { wholePath: boolean; tokens?: GlobToken[] } {
  const anchored = pattern.startsWith("/");
  const body = anchored ? pattern.slice(1) : pattern;
  const wholePath = anchored || body.includes("/");
  return { wholePath, tokens: compileGlob(Buffer.from(body, "latin1"), wholePath) };
}

const byteOf = (character: string) => character.charCodeAt(0);
const SLASH = byteOf("/");
const STAR = byteOf("*");
const BACKSLASH = byteOf("\\");
const BRACKET_OPEN = byteOf("[");
const BRACKET_CLOSE = byteOf("]");

type GlobToken =
  | { kind: "byte"; value: number }
  /** One byte other than `/`; `set` limits which. */
  | { kind: "one"; set?: ReadonlySet<number>; negated?: boolean }
  /** Zero or more bytes; `slash` allows `/`. */
  | { kind: "star"; slash: boolean }
  /** Optional group: either skip the next `length` tokens or match them. */
  | { kind: "optional"; length: number };

/** Tokens of a pattern, or `undefined` for one that Git never matches. */
function compileGlob(pattern: Uint8Array, wholePath: boolean): GlobToken[] | undefined {
  const tokens: GlobToken[] = [];
  /** Token count right after the latest group for whole directories. */
  let directories = -1;
  for (let index = 0; index < pattern.length; index++) {
    const value = pattern[index];
    if (value === STAR) {
      let end = index;
      while (pattern[end] === STAR) end++;
      const component =
        end - index > 1 &&
        (index === 0 || pattern[index - 1] === SLASH) &&
        (end === pattern.length ||
          pattern[end] === SLASH ||
          (pattern[end] === BACKSLASH && pattern[end + 1] === SLASH));
      if (!component || !wholePath) {
        tokens.push({ kind: "star", slash: false });
      } else if (pattern[end] !== SLASH) {
        tokens.push({ kind: "star", slash: true });
      } else {
        // A double-asterisk component followed by `/` matches zero or more whole directories. A
        // second one right after it adds nothing but matching time.
        if (directories !== tokens.length) {
          tokens.push({ kind: "optional", length: 2 });
          tokens.push({ kind: "star", slash: true });
          tokens.push({ kind: "byte", value: SLASH });
          directories = tokens.length;
        }
        end++;
      }
      index = end - 1;
    } else if (value === byteOf("?")) {
      tokens.push({ kind: "one" });
    } else if (value === BRACKET_OPEN) {
      const bracket = parseBracketExpression(pattern, index);
      if (bracket === undefined) return undefined;
      tokens.push({ kind: "one", set: bracket.set, negated: bracket.negated });
      index = bracket.end;
    } else if (value === BACKSLASH) {
      if (++index >= pattern.length) return undefined;
      tokens.push({ kind: "byte", value: pattern[index] });
    } else {
      tokens.push({ kind: "byte", value });
    }
  }
  return tokens;
}

/** Inclusive byte ranges of each POSIX class in the C locale. */
const POSIX_CLASSES: Readonly<Record<string, readonly (readonly [number, number])[]>> = {
  alnum: [
    [0x30, 0x39],
    [0x41, 0x5a],
    [0x61, 0x7a],
  ],
  alpha: [
    [0x41, 0x5a],
    [0x61, 0x7a],
  ],
  blank: [
    [0x09, 0x09],
    [0x20, 0x20],
  ],
  cntrl: [
    [0x00, 0x1f],
    [0x7f, 0x7f],
  ],
  digit: [[0x30, 0x39]],
  graph: [[0x21, 0x7e]],
  lower: [[0x61, 0x7a]],
  print: [[0x20, 0x7e]],
  punct: [
    [0x21, 0x2f],
    [0x3a, 0x40],
    [0x5b, 0x60],
    [0x7b, 0x7e],
  ],
  // Git's own table leaves out vertical tab and form feed.
  space: [
    [0x09, 0x0a],
    [0x0d, 0x0d],
    [0x20, 0x20],
  ],
  upper: [[0x41, 0x5a]],
  xdigit: [
    [0x30, 0x39],
    [0x41, 0x46],
    [0x61, 0x66],
  ],
};

/** The bytes a bracket expression names; `undefined` when it is unterminated or malformed. */
function parseBracketExpression(
  pattern: Uint8Array,
  start: number,
): { set: Set<number>; negated: boolean; end: number } | undefined {
  const set = new Set<number>();
  let index = start + 1;
  const negated = pattern[index] === byteOf("!") || pattern[index] === byteOf("^");
  if (negated) index++;
  // The byte a following `-` ranges from; none after a range or a class.
  let previous: number | undefined;
  for (let first = true; first || pattern[index] !== BRACKET_CLOSE; first = false, index++) {
    if (index >= pattern.length) return undefined;
    let value = pattern[index];
    if (
      value === byteOf("-") &&
      previous !== undefined &&
      index + 1 < pattern.length &&
      pattern[index + 1] !== BRACKET_CLOSE
    ) {
      value = pattern[++index];
      if (value === BACKSLASH) {
        if (++index >= pattern.length) return undefined;
        value = pattern[index];
      }
      for (let member = previous; member <= value; member++) set.add(member);
      previous = undefined;
      continue;
    }
    if (value === BRACKET_OPEN && pattern[index + 1] === byteOf(":")) {
      const close = pattern.indexOf(BRACKET_CLOSE, index + 2);
      if (close === -1) return undefined;
      if (close > index + 2 && pattern[close - 1] === byteOf(":")) {
        const name = String.fromCharCode(...pattern.subarray(index + 2, close - 1));
        if (!Object.hasOwn(POSIX_CLASSES, name)) return undefined;
        for (const [from, to] of POSIX_CLASSES[name])
          for (let member = from; member <= to; member++) set.add(member);
        previous = undefined;
        index = close;
        continue;
      }
    }
    if (value === BACKSLASH) {
      if (++index >= pattern.length) return undefined;
      value = pattern[index];
    }
    set.add(value);
    previous = value;
  }
  return { set, negated, end: index };
}

/** Linear-time simulation of the token automaton: O(tokens * candidate bytes). */
function matchGlob(tokens: readonly GlobToken[], candidate: Uint8Array): boolean {
  let states = closeGlobStates(tokens, [0]);
  for (const value of candidate) {
    const next: number[] = [];
    for (const state of states) {
      const token = tokens[state];
      if (token === undefined || token.kind === "optional") continue;
      if (globTokenAccepts(token, value)) next.push(token.kind === "star" ? state : state + 1);
    }
    states = closeGlobStates(tokens, next);
    if (states.size === 0) return false;
  }
  return states.has(tokens.length);
}

function globTokenAccepts(token: Exclude<GlobToken, { kind: "optional" }>, value: number): boolean {
  if (token.kind === "byte") return token.value === value;
  if (token.kind === "star") return token.slash || value !== SLASH;
  return value !== SLASH && (token.set === undefined || token.set.has(value) !== token.negated);
}

function closeGlobStates(tokens: readonly GlobToken[], initial: readonly number[]): Set<number> {
  const states = new Set<number>();
  const pending = [...initial];
  while (pending.length > 0) {
    const state = pending.pop() as number;
    if (states.has(state)) continue;
    states.add(state);
    const token = tokens[state];
    if (token?.kind === "star") pending.push(state + 1);
    if (token?.kind === "optional") pending.push(state + 1, state + 1 + token.length);
  }
  return states;
}
