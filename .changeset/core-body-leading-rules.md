---
"@topik/core": patch
---

A page whose body starts with `---` directly after its frontmatter and has another `---` later keeps the text between them. That text was read as a second frontmatter block and left out when the page was rendered. The compiled content spells the first rule `***`; the source file is unchanged.
