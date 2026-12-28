import { describe, expect, test } from "vite-plus/test";
import type { Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { tagFromMarkdown, tagSyntax, TagSyntaxError } from "./index.js";
import { declarations, meaning, write } from "./test-support.js";

const options = { expressions: true };

describe.each([true, false])("GFM autolink literals (tags first: %s)", (tagsFirst) => {
  function parse(source: string): Root {
    const syntax = [tagSyntax(declarations, options), gfm()];
    const readers = [tagFromMarkdown(declarations, options), gfmFromMarkdown()];
    return fromMarkdown(source, {
      extensions: tagsFirst ? syntax : syntax.reverse(),
      mdastExtensions: tagsFirst ? readers : readers.reverse(),
    });
  }

  function diagnostics(source: string): unknown {
    try {
      parse(source);
    } catch (error) {
      if (error instanceof TagSyntaxError) return error.diagnostics;
      throw error;
    }
    return [];
  }

  test.each([
    "https://example.com/{% $a.id %}",
    "https://example.com{% $a.id %}",
    "https://example.com/{%$a.id%}",
    "http://example.com/a.{% badge /%}",
    "https://example.com/{%badge /%}",
    "https://example.com/{%badge%}",
    "https://example.com/{%add/%}",
    "https://example.com/{%/badge%}",
    "https://example.com/{%ad /%}",
    "https://example.com/{%b2 a=1 %}",
    "https://example.com/{%ad\u00a0/%}",
    'https://example.com/{%ad label="*test*" /%}',
    'https://example.com/{%ad href="https://example.com/x" /%}',
    "www.example.com{% badge /%}",
    "www.example.com/{% badge /%}",
    String.raw`https://example.com/\\{% badge /%}`,
    "> - **see** (https://example.com){% badge /%}",
    "first\nhttps://example.com/{%22a%22}{% badge /%}",
    "first\nhttps://example.com/{%22}/{%e9}/{% badge /%}",
  ])("reports the tag swallowed by the URL in %j", (source) => {
    const lines = source.split("\n");
    const column = lines.at(-1)!.search(/\{%(?!22|e9)/) + 1;
    expect(diagnostics(source)).toEqual([
      expect.objectContaining({ id: "tag-placement-invalid", line: lines.length, column }),
    ]);
  });

  test("reports a swallowed closing tag", () => {
    expect(diagnostics("{% badge %}https://example.com{% /badge %}")).toEqual([
      expect.objectContaining({ id: "tag-placement-invalid", column: 31 }),
      expect.objectContaining({ id: "missing-closing", column: 1 }),
    ]);
  });

  test.each([
    "https://example.com/{id}",
    "https://example.com/?q={%22a%22:1}",
    "https://example.com/{%e4%b8%ad}",
    "https://example.com/{%C3%A9}",
    "https://example.com/{%cF%80}",
    "https://example.com/{%e9}",
    "https://example.com/{%E9}",
    "https://example.com/{%e9t%e9}",
    "https://example.com/{%e9",
    "https://example.com/{%cF",
    String.raw`https://example.com/\{%x`,
    String.raw`https://example.com/\\\{%x`,
    "<https://example.com/{%x>",
  ])("keeps the link %j", (source) => {
    const tree = parse(source);
    expect(tree.children).toMatchObject([
      { type: "paragraph", children: [{ type: "link", url: source.replace(/^<|>$/g, "") }] },
    ]);
    expect(meaning(parse(write(tree)))).toEqual(meaning(tree));
  });

  test.each([
    ["user@example.com{% badge /%}", ["link", "tagText"]],
    ["<https://example.com/>{% badge /%}", ["link", "tagText"]],
    ["https://example.com/{%e9 and {% $a.id %}", ["link", "text", "tagVariable"]],
    ["https://example.com/{%e9\nValue: {50%}", ["link", "text"]],
    ["https://example.com/{%e9 *a\nb* {50%}", ["link", "text", "emphasis", "text"]],
    ["https://example.com/{%e9 *a*\n{50%}", ["link", "text", "emphasis", "text"]],
    ["https://example.com/{%e9 https://example.com/{%e9", ["link", "text", "link"]],
    ["www.example.com {% $a.id %}", ["link", "text", "tagVariable"]],
    ["https://{% $host %}/x", ["text", "tagVariable", "text"]],
  ])("keeps the tag in %j", (source, types) => {
    const [paragraph] = parse(source).children;
    expect("children" in paragraph && paragraph.children.map((node) => node.type)).toEqual(types);
  });

  test.each(["https://example.com/{% x", "HTTPS://example.com/{% x", "WWW.example.com/{%x"])(
    "reads back the literal text %j",
    (value) => {
      const text: Root = {
        type: "root",
        children: [{ type: "paragraph", children: [{ type: "text", value }] }],
      };
      expect(diagnostics(write(text))).toEqual([]);
    },
  );
});
