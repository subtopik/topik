---
"@topik/codemod": patch
---

`topik-codemod mintlify` no longer loses a page when two files differ only in the case of their extension, such as `guide.mdX` and `guide.mdx`. One is renamed to `guide.md`; the other keeps its name and is reported as an error.
