import { CONTENT_LIMITS } from "@topik/content";
import { describe, expect, test } from "vite-plus/test";
import { transformMintlify } from "./mintlify";

describe("codemod parser admission", () => {
  const unmatchedCode = Array.from({ length: 128 }, (_, index) => "`".repeat(index + 1) + " ").join(
    "",
  );
  // Each distinct unmatched run rescans the rest of its long paragraph.
  const expensiveCode = unmatchedCode + "word ".repeat(50_000);

  test.each([
    ["source length", "x".repeat(CONTENT_LIMITS.sourceLength + 1), "source length"],
    ["unmatched code delimiters", expensiveCode, "parser step"],
    ["nested quotes", "> ".repeat(CONTENT_LIMITS.treeDepth + 1) + "Text.", "tree depth"],
    ["nested emphasis", "*_".repeat(5_000) + "Text." + "_*".repeat(5_000), "parser step"],
    ["wide tree", "* * *\n\n".repeat(CONTENT_LIMITS.treeNodes + 1), "tree node"],
  ])(
    "refuses excessive %s before scanning tags",
    (_name, source, limit) => {
      for (const original of [source, `<Note>\n${source}\n</Note>\n`]) {
        const result = transformMintlify(original);
        expect(result).toMatchObject({ content: original, changed: false });
        expect(result.warnings).toEqual([
          { line: 1, column: 1, message: expect.stringContaining(`${limit} limit`) },
        ]);
      }
      // These inputs do seconds of parser work by design; loaded CI runners exceed the 5 s default.
    },
    30_000,
  );

  test("weights delimiters at their original offsets after CRLF and frontmatter", () => {
    const source = `\uFEFF---\r\ntitle: Example\r\n---\r\n\r\n<Note>\r\n${expensiveCode}\r\n</Note>\r\n`;
    expect(transformMintlify(source)).toEqual({
      content: source,
      changed: false,
      warnings: [{ line: 1, column: 1, message: expect.stringContaining("parser step limit") }],
    });
  });

  test("reads thematic breaks in CRLF list items as breaks, not nested lists", () => {
    const source = "<Note>List</Note>\n\n" + "- Item\n  * * *\n".repeat(4_200);
    const result = transformMintlify(source.replaceAll("\n", "\r\n"));
    expect(result.warnings).toEqual([]);
    expect(result.changed).toBe(true);
  });

  test.each([
    ["fenced code", `~~~mdx\n${unmatchedCode.repeat(20)}\n<Note>literal</Note>\n~~~`],
    ["inline code", "`" + "*_[]!~ ".repeat(20_000) + "`"],
  ])("keeps large %s payloads opaque to the parser budget", (_name, literal) => {
    const source = `<Note>\n${literal}\n</Note>\n`;
    expect(transformMintlify(source)).toEqual({
      content: `{% callout variant="info" %}\n${literal}\n{% /callout %}\n`,
      changed: true,
      warnings: [],
    });
  });

  test.each([
    ["name", "a".repeat(100_000) + "!"],
    ["run of names", "a!".repeat(50_000)],
    ["unclosed brace", `"${"a={".repeat(33_000)}"`],
  ])("reads a long invalid attribute %s once", (_name, attributes) => {
    const source = `<Note ${attributes}>\nText.\n</Note>\n`;
    const start = performance.now();
    expect(transformMintlify(source)).toEqual({
      content: source,
      changed: false,
      warnings: [{ line: 1, column: 7, message: "Unsupported attributes on <Note>" }],
    });
    // Reading it again from each character took over 10 s.
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});
