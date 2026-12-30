import * as fc from "fast-check";
import { expect, test } from "vite-plus/test";
import {
  compileTopikContent,
  formatTopikContent,
  parseDocument,
  writeDocument,
  type ContentDocument,
} from "./index.js";
import { parse, withoutPositions } from "./test-helpers.js";

test("leading YAML frontmatter remains an inert root node through source writing", () => {
  const source =
    '---\ntitle: First lesson\nsummary: "Use {% $student.name %} literally"\n---\n\n# Welcome\n\nBody.';
  const document = parse(source);
  expect(document.children).toMatchObject([
    { type: "yaml", value: 'title: First lesson\nsummary: "Use {% $student.name %} literally"' },
    { type: "heading" },
    { type: "paragraph" },
  ]);
  const written = writeDocument(document);
  expect(written).toContain('summary: "Use {% $student.name %} literally"');
  expect(withoutPositions(parse(written))).toEqual(withoutPositions(document));
  expect(writeDocument(parse(written))).toBe(written);
});

test("a later --- remains Markdown and a misplaced YAML node is refused", () => {
  const document = parse("# Welcome\n\n---\n\nBody.");
  expect(document.children.map((child) => child.type)).toEqual([
    "heading",
    "thematicBreak",
    "paragraph",
  ]);
  const invalid = {
    type: "root",
    children: [
      { type: "paragraph", children: [{ type: "text", value: "First." }] },
      { type: "yaml", value: "title: Late" },
    ],
  } as ContentDocument;
  expect(() => writeDocument(invalid)).toThrow("YAML frontmatter must be the first root child");
  expect(parseDocument("---\ntitle: First\n---\n\nText.").ok).toBe(true);
});

function tree(source: string) {
  const result = compileTopikContent(source);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.tree;
}

function format(source: string): string {
  const result = formatTopikContent(source);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.formatted;
}

test.each([
  ["a quote and lists", "> quote\n\n- a\n- b\n\n1. one\n2. two\n"],
  ["a footnote", "Text[^1]\n\n[^1]: note\n"],
  ["a nested fence", "- a\n\n  ---\n\n  b\n"],
  ["an indented fence", "- a\n\n ---\n\n> b\n"],
  ["a longer fence", "- a\n\n----\n\n> b\n"],
])("an unclosed leading --- is a thematic break before %s", (_name, body) => {
  for (const opening of ["---\n\n", "--- \t\n\n", "\uFEFF---\n\n", "---\r\n\r\n", "---\r\r"]) {
    const source = opening + body;
    const expected = `***\n\n${body}`;
    expect(withoutPositions(parse(source))).toEqual(withoutPositions(parse(expected)));
    expect(tree(source)).toEqual(tree(expected));
    expect(format(source).replace(/^\uFEFF/u, "")).toBe(format(expected));
  }
});

test("every closed leading block is frontmatter, and nothing else is", async () => {
  const line = fc.oneof(
    fc.constantFrom("---", "--- ", "---\t", " ---", "----", "--", "---a", "---\u00A0", "", "a: b"),
    fc.string({ unit: fc.constantFrom("-", " ", "\t", "a", "\uFEFF"), maxLength: 5 }),
  );
  const source = fc
    .tuple(
      fc.constantFrom("", "\uFEFF", "\uFEFF\uFEFF"),
      fc.oneof(fc.constantFrom("---", "--- \t"), line),
      fc.array(fc.tuple(fc.constantFrom("\n", "\r\n", "\r"), line), { maxLength: 6 }),
    )
    .map(([mark, first, rest]) => mark + first + rest.flat().join(""));
  let closed = 0;
  await fc.assert(
    fc.property(source, (text) => {
      const lines = text.replace(/^\uFEFF/u, "").split(/\r\n|\r|\n/u);
      const fence = (value: string) => /^---[ \t]*$/u.test(value);
      const end = fence(lines[0]) ? lines.findIndex((value, at) => at > 0 && fence(value)) : -1;
      const first = parse(text).children[0];
      if (end < 0) expect(first?.type).not.toBe("yaml");
      else {
        closed++;
        expect(first).toMatchObject({ type: "yaml", value: lines.slice(1, end).join("\n") });
      }
    }),
    { seed: 484, numRuns: 2_000 },
  );
  expect(closed).toBeGreaterThan(200);
});
