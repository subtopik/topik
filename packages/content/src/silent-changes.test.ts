import { describe, expect, test } from "vite-plus/test";
import {
  analyzeTopikContent,
  compileTopikContent,
  formatTopikContent,
  validateTopikContent,
} from "./index";
import { evaluateDocumentForRendering } from "./evaluate";
import { parseDocumentTree } from "./parser";
import { components } from "./registry";

function format(source: string): string {
  const result = formatTopikContent(source);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.formatted;
}

describe("a checkbox after an empty list item", () => {
  test.each([
    ["-\n[x] a", "-\n\n\\[x] a\n"],
    ["1.\n[ ] a", "1.\n\n\\[ ] a\n"],
    ["- -\n  [x] a", "- -\n  \\[x] a\n"],
  ])("stays text outside the item: %j", (source, formatted) => {
    const { document } = parseDocumentTree(source);
    expect(JSON.stringify(document)).not.toContain('"checked":true');
    expect(format(source)).toBe(formatted);
    expect(format(formatted)).toBe(formatted);
  });

  test("is a reference when it has a definition", () => {
    const source = "-\n[x] a\n\n[x]: https://example.com\n";
    expect(analyzeTopikContent(source).links).toMatchObject([{ href: "https://example.com" }]);
    expect(format(source)).toBe("-\n\n[x] a\n\n[x]: https://example.com\n");
  });

  test.each(["- [x] a\n", "- - [ ] a\n", "-\n  [x] a\n", "- [b]: c\n  [x] a\n"])(
    "sets the state of its own item: %j",
    (source) => {
      expect(JSON.stringify(parseDocumentTree(source).document)).toMatch(/"checked":(true|false)/u);
      expect(format(source)).toMatch(/\[[x ]\] a/u);
      expect(format(source)).not.toContain("\\[");
    },
  );
});

describe("heading ID syntax in alternative text", () => {
  test.each([
    "![{%#x%}](a.png)",
    "![a {% #x %} b][c]\n\n[c]: a.png",
    "# ![{%#x%}](a.png) {% #id %}",
    "![[{%#x%}](b)](a.png)",
  ])("stays text: %j", (source) => {
    const authored = /\{%\s*#x\s*%\}/u.exec(source)![0];
    const alt = (document: unknown) => /"alt":"([^"]*)"/u.exec(JSON.stringify(document))![1];
    expect(alt(parseDocumentTree(source).document)).toContain(authored);
    expect(alt(parseDocumentTree(format(source)).document)).toContain(authored);
  });

  test("is still refused in a link", () => {
    expect(validateTopikContent("[{%#x%}](https://example.com)").diagnostics).toMatchObject([
      { id: "topik-heading-id-placement" },
    ]);
  });
});

describe("anchors of accordions in footnotes", () => {
  const note = (label: string, title: string) =>
    `[^${label}]: {% accordion title="${title}" %}\n    note ${label}\n    {% /accordion %}\n`;

  function targets(source: string): { id: string; kind: string }[] {
    return analyzeTopikContent(source).anchors.map(({ id, kind }) => ({ id, kind }));
  }

  /** The rendered ID of the accordion in each footnote, by footnote label. */
  function noteIds(source: string): Record<string, string | undefined> {
    const rendered = evaluateDocumentForRendering(
      parseDocumentTree(source).document!,
      {},
      components,
    );
    return Object.fromEntries(
      rendered.children.flatMap((node) =>
        node.type === "footnoteDefinition"
          ? [[node.identifier, /"topikAnchorId":"([^"]*)"/u.exec(JSON.stringify(node))?.[1]]]
          : [],
      ),
    );
  }

  test.each([
    `${note("1", "A")}\n# A\n\n[go](#a)[^1]\n`,
    `${note("2", "A")}\n${note("1", "A")}\nText[^1] and[^2]\n\n{% accordion title="A" %}\ny\n{% /accordion %}\n`,
    `${note("1", "A 1")}\n# A {% #a-1 %}\n\n# A\n\n# A\n\nText[^1]\n`,
  ])("do not change when the definition moves: %#", (source) => {
    const formatted = format(source);
    expect(formatted).not.toBe(source);
    expect(targets(formatted)).toEqual(targets(source));
    expect(noteIds(formatted)).toEqual(noteIds(source));
  });

  test("are numbered by first reference, not by where the notes are written", () => {
    const source = `${note("2", "A")}\n${note("1", "A")}\n# A\n\nText[^1] and[^2]\n`;
    expect(noteIds(source)).toEqual({ "1": "a-1", "2": "a-2" });
    expect(noteIds(format(source))).toEqual({ "1": "a-1", "2": "a-2" });
  });

  test("are numbered after the page, and rendered as analyzed", () => {
    const source = `${note("1", "A")}\n# A\n\n[go](#a)[^1]\n`;
    expect(targets(source)).toEqual([
      { id: "a", kind: "heading" },
      { id: "a-1", kind: "accordion" },
    ]);
    const rendered = JSON.stringify(
      evaluateDocumentForRendering(parseDocumentTree(source).document!, {}, components),
    );
    expect(rendered).toContain('"hProperties":{"id":"a"}');
    expect(rendered).toContain('"topikAnchorId":"a-1"');
  });
});

describe("underscores inside words of any script", () => {
  test.each(["é_é ", "语_言 ", "сло_во "])("do not use the parser budget: %s", (word) => {
    expect(compileTopikContent(word.repeat(2400)).ok).toBe(true);
  });
});

describe("invisible characters in mail and phone links", () => {
  test.each([
    "[t](mailto:a\u202e@b.example)",
    "[t](MAILTO:a\u200b@b.example)",
    "[t](tel:\u20661)",
    "[t][l]\n\n[l]: tel:1\u200c",
    "[t](mailto:a\u200d@b.example?subject=x)",
    "[t](mailto:a@b.example#\u200d)",
    "[t](mailto:a@b.example?subject=a\u202eb)",
    "[t](mailto:a@b.example?subject=a\u200bb)",
    '{% card title="t" href="mailto:a\u202e@b.example" /%}',
  ])("are refused: %j", (source) => {
    expect(validateTopikContent(source).diagnostics).toMatchObject([{ id: "link-url-invisible" }]);
  });

  test.each([
    "[t](mailto:a@b.example?subject=\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645)",
    "[t](MAILTO:a@b.example?subject=\u{1f469}\u200d\u{1f4bb})",
    "[t](mailto:a@b.example?body=co\u00adoperate)",
    '{% card title="t" href="mailto:a@b.example?subject=\u{1f469}\u200d\u{1f4bb}" /%}',
  ])("are accepted inside words and emoji after the question mark: %j", (source) => {
    expect(validateTopikContent(source).diagnostics).toEqual([]);
  });

  test.each(["[t](mailto:a%E2%80%AE@b.example)", "[t](mailto:jörg@b.example)", "[t](tel:+1-2)"])(
    "are accepted when encoded or absent: %j",
    (source) => expect(validateTopikContent(source).ok).toBe(true),
  );
});
