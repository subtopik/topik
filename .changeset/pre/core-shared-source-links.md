---
"@topik/core": patch
"@topik/content": patch
---

Links between pages that several sources in a manifest read, such as two Wikis in one directory, now select the page of the linking document's own Wiki, Course or collection. `./two.md` failed with `link-page-not-found` and folder links such as `./files/` with `link-reference-ambiguous`, although `./two` worked in a Wiki. Source planning follows the same rule and leaves such links as written.

A link to a page that only several other sources read, or to a stem that two pages of one source share, now reports `link-reference-ambiguous` instead of `link-page-not-found`, and the message says how to name one page. `compileResourceLinks` accepts `sourceConfigsByResource`, the configuration that declares each document.
