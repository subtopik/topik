---
"@topik/codemod": patch
---

Report a warning and keep source unchanged when the Mintlify codemod encounters an unterminated tag header (such as `<Note title="oops` or `</Note` without a closing `>`). Previously `findNextTag` returned `null` silently, allowing earlier tags to be partially converted or broken `.mdx` files to be renamed to `.md` with no warnings. As with any other page kept with a warning, the `.mdx` pages in that run keep their extension until the page is fixed.
