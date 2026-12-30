import { parseDocument } from "@topik/content";
import * as fc from "fast-check";
import { expect, test } from "vite-plus/test";
import { markdownFrontmatter } from "./frontmatter";
import { parseMarkdownFrontmatter } from "./shared";

test.each(["\n", "\r\n", "\r"])(
  "accepts fence whitespace with exact header boundaries using %j",
  (eol) => {
    for (const bom of ["", "\uFEFF"]) {
      for (const opening of ["", " ", "\t", " \t"]) {
        for (const closing of ["", " ", "\t", "\t "]) {
          for (const metadata of [
            "",
            "id: stable",
            "id: stable" + eol + "title: Authored Title # Café",
          ]) {
            for (const body of ["", eol + "# Heading" + eol]) {
              const prefix = `${bom}---${opening}${eol}`;
              const raw = `${prefix}${metadata}${metadata ? eol : ""}---${closing}${body}`;
              const content = body.slice(eol.length);
              const result = markdownFrontmatter(raw)!;
              expect(result).toEqual({
                frontmatter: metadata,
                content,
                start: prefix.length,
                end: prefix.length + metadata.length,
                bodyStart: raw.length - content.length,
              });
              expect(raw.slice(result.start, result.end)).toBe(metadata);
              expect(parseMarkdownFrontmatter(raw, "intro.md").content).toBe(content);
            }
          }
        }
      }
    }
  },
);

test.each([
  " ---\nid: stable\n---\n",
  "--- text\nid: stable\n---\n",
  "---\nid: stable\n--- text\n",
  "---\nid: stable\n ---\n",
  "--- \nid: stable\n",
  "--- \n---\u00a0\n",
])("does not accept invalid or incomplete fences: %j", (raw) => {
  expect(markdownFrontmatter(raw)).toBeUndefined();
});

test("a body that opens with a closed --- block reads as it does in its file", async () => {
  // A blank line first makes a leading `---` a rule and changes nothing else.
  const nodes = (content: string) => {
    const result = parseDocument(content);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    return JSON.stringify(result.document.children, (key, value) =>
      key === "position" ? undefined : value,
    );
  };
  const line = fc.constantFrom("---", "--- ", "---\t", " ---", "----", "", "text", "- a", "> b");
  let rules = 0;
  await fc.assert(
    fc.property(
      fc.constantFrom("\n", "\r\n", "\r"),
      fc.constantFrom("", "title: A"),
      fc.array(line, { maxLength: 7 }),
      (eol, metadata, lines) => {
        const body = lines.join(eol);
        const header = ["---", ...(metadata ? [metadata] : []), "---", ""].join(eol);
        const { content } = parseMarkdownFrontmatter(header + body, "post.md");
        expect(content).toHaveLength(body.length);
        expect(nodes(content)).toBe(nodes(eol + body));
        if (content !== body) {
          rules++;
          expect(content).toBe(body.replace(/^---/u, "***"));
        }
      },
    ),
    { seed: 484, numRuns: 2_000 },
  );
  expect(rules).toBeGreaterThan(100);
});
