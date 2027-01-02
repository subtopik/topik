---
"@topik/core": patch
---

Source updates no longer refuse two kinds of valid edit with `round-trip-mismatch`: editing a page that links to a download whose file name contains `(`, `)`, `!` or `'`, and changing the slug or path of a page whose title comes from it. The title is then written to the frontmatter.
