import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  formatTopikContent,
  parseDocument,
  rewriteTopikAssetOccurrences,
  sameDocumentMeaning,
  validateDocument,
  writeDocument,
  type ContentDocument,
} from "./index.js";
import { formatDocument } from "./markdown.js";
import { parse, withoutPositions } from "./test-helpers.js";
import * as writer from "./writer.js";

afterEach(() => vi.restoreAllMocks());

test.each([
  ["**Hello**", "__Hello__\n"],
  ["1. One\n2. Two", "1) One\n2) Two"],
  ["[Read][ID]\n\n[id]: /guide", "[Read][id]\n\n[ID]: /guide"],
  ["[Read][Read]\n\n[Read]: /guide", "[Read][]\n\n[Read]: /guide"],
])("ignores cosmetic normalization of %s", (before, after) => {
  expect(sameDocumentMeaning(parse(before), parse(after))).toBe(true);
});

test.each([
  ["Text", "Text&#32;"],
  ["*Text*", "**Text**"],
  ["[Read](/guide)", "[Read](/other)"],
  ["[Read](/guide)", '[Read](/guide "")'],
  ['![Image](image.png "Title")', '![Other](image.png "Title")'],
  ["## Heading {% #one %}", "## Heading {% #two %}"],
  ["- One\n- Two", "- One\n\n- Two"],
  ["{% callout %}\nText\n{% /callout %}", '{% callout title="" %}\nText\n{% /callout %}'],
  ["{% if 0 %}\nA\n{% /if %}", "{% if -0 %}\nA\n{% /if %}"],
])("detects changed authored meaning in %s", (before, after) => {
  expect(sameDocumentMeaning(parse(before), parse(after))).toBe(false);
});

test("rejects a valid but lossy serializer result without returning partial output", () => {
  const source = "  ![Image](old.png)\r\n";
  vi.spyOn(writer, "serializeDocument").mockReturnValue("Image disappeared.\n");
  for (const result of [
    formatTopikContent(source),
    rewriteTopikAssetOccurrences(source, () => "new.png"),
  ]) {
    expect(result).toMatchObject({
      ok: false,
      source,
      diagnostics: [expect.objectContaining({ id: "topik-write-failed" })],
    });
    expect(result).not.toHaveProperty("formatted");
    expect(result).not.toHaveProperty("content");
  }
});

test("checks unselected branches without evaluating their conditions", () => {
  const source = "{% if $missing %}\nKeep\n{% else /%}\nAlso keep\n{% /if %}";
  vi.spyOn(writer, "serializeDocument").mockReturnValue(source.replace("Also keep", "Changed"));
  expect(formatTopikContent(source)).toMatchObject({ ok: false, source });
});

test("writing and formatting merge adjacent nested emphasis; rewriting keeps it", () => {
  const source = "***_a_****_a_***";
  const strong = {
    type: "strong",
    children: [{ type: "emphasis", children: [{ type: "text", value: "a" }] }],
  };
  // Parsing keeps the authored nesting; both letters carry emphasis and strong.
  const authored = [
    { type: "paragraph", children: [{ type: "emphasis", children: [strong, strong] }] },
  ];
  const expected = [
    {
      type: "paragraph",
      children: [
        {
          type: "emphasis",
          children: [{ type: "strong", children: [{ type: "text", value: "aa" }] }],
        },
      ],
    },
  ];
  const document = parse(source);
  expect(withoutPositions(document.children)).toEqual(authored);
  const outputs = [writeDocument(document)];
  expect(outputs[0]).toBe("_**aa**_\n");
  for (const result of [formatTopikContent(source), formatDocument(source)]) {
    expect(result.ok).toBe(true);
    if (!result.ok || typeof result.formatted !== "string")
      throw new Error("Expected formatted content");
    outputs.push(result.formatted);
  }
  for (const output of outputs) {
    const reparsed = parse(output);
    expect(withoutPositions(reparsed.children)).toEqual(expected);
    expect(sameDocumentMeaning(document, reparsed)).toBe(true);
  }
  // Targeted rewrites keep the authored nesting, so tree positions stay stable.
  const rewritten = rewriteTopikAssetOccurrences(source, () => undefined);
  expect(rewritten.ok).toBe(true);
  if (!rewritten.ok) throw new Error("Expected rewritten content");
  const reparsed = parse(rewritten.content);
  expect(withoutPositions(reparsed.children)).toEqual(authored);
  expect(sameDocumentMeaning(document, reparsed)).toBe(true);
});

test("merges adjacent text nodes while retaining an explicit empty title", () => {
  const document = parse('[Read](/guide "")');
  const paragraph = document.children[0];
  if (paragraph.type !== "paragraph" || paragraph.children[0].type !== "link")
    throw new Error("Expected link");
  const link = paragraph.children[0];
  link.children = [
    { type: "text", value: "Re" },
    { type: "text", value: "ad" },
  ];
  const written = writeDocument(document);
  expect(parseDocument(written)).toMatchObject({
    ok: true,
    document: { children: [{ children: [{ title: "", children: [{ value: "Read" }] }] }] },
  });
});

test("writes a code node whose language or metadata is an empty string", () => {
  for (const [header, expected] of [
    [{ lang: "" }, "```\nx\n```\n"],
    [{ lang: "", meta: "" }, "```\nx\n```\n"],
    [{ lang: null, meta: "" }, "```\nx\n```\n"],
    [{ meta: "" }, "```\nx\n```\n"],
    [{ lang: "", meta: null }, "```\nx\n```\n"],
    [{ lang: "js", meta: "" }, "```js\nx\n```\n"],
  ] as const) {
    const document = {
      type: "root",
      children: [{ type: "code", value: "x", ...header }],
    } as ContentDocument;
    expect(validateDocument(document)).toEqual([]);
    expect(writeDocument(document)).toBe(expected);
  }
});

test("refuses metadata without a language, absent or empty", () => {
  for (const lang of [undefined, null, ""]) {
    const document = {
      type: "root",
      children: [{ type: "code", value: "x", lang, meta: "title" }],
    } as ContentDocument;
    expect(validateDocument(document)).toHaveLength(1);
  }
});
