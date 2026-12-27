---
"@topik/core": patch
"@topik/cli": patch
---

A page whose body starts with `---` directly after its frontmatter and has another `---` later keeps the text between them. That text was read as a second frontmatter block and left out when the page was rendered. The compiled content spells the first rule `***`; the source file is unchanged.

Source planning and initialization refuse resource content that itself starts with a YAML block, with `content-unrepresentable`. In a file, that block would follow the page's frontmatter and read as text between two rules. Remove the block from the content first. The source-writing guide shipped with the CLI describes this.
