---
"@topik/content": patch
"@topik/codemod": patch
---

Bound more slow Markdown parsing. A paragraph with thousands of unclosed inline comments, declarations or parenthesized link titles is now refused with `topik-content-limit` instead of taking seconds to minutes. Fenced code full of list or quote markers, and a long run of spaces in a heading with an explicit ID, no longer slow validation down. Long code listings of nested lists, such as YAML, no longer count toward the parser limit.
