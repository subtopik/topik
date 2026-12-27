/** Find the same Markdown header boundary for compilation and source byte inspection. */
export function markdownFrontmatter(raw: string) {
  // CRLF, LF and lone CR end lines, as in the content parser.
  const match = raw.match(
    /^(\uFEFF?---[ \t]*(?:\r\n|\r|\n))(?:---[ \t]*(?:\r\n|\r|\n|$)|([\s\S]*?)(?:\r\n|\r|\n)---[ \t]*(?:\r\n|\r|\n|$))/,
  );
  if (!match) return undefined;
  const frontmatter = match[2] ?? "";
  const start = match[1].length;
  return {
    frontmatter,
    content: raw.slice(match[0].length),
    start,
    end: start + frontmatter.length,
    bodyStart: match[0].length,
  };
}

/**
 * The compiled content of a Markdown file: its body, as a document of its own. Readers of a
 * Resource cannot know that its frontmatter was removed, so a body that opens with `---` and has
 * another `---` line later would read as frontmatter again. That first rule is spelled `***`; it
 * is as long, so offsets still match the file.
 */
export function markdownContent(raw: string): string {
  const match = markdownFrontmatter(raw);
  if (!match) return raw.replace(/^\uFEFF/u, "");
  return markdownFrontmatter(match.content) ? match.content.replace("---", "***") : match.content;
}
