---
"@topik/codemod": patch
---

`topik-codemod mintlify` drops the spaces or tabs between an opening tag and body text on the same line, as in `<Note>    Text</Note>`. The converted body previously started a line with that indentation, which Markdown reads as a code block, and the file was reported as converted without a warning.
