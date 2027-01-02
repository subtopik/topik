---
"@topik/cli": patch
"@topik/codemod": patch
"@topik/content": patch
---

`topik dev --open` and the `o` key open the editor without the pairing code in the link, because other users of the machine may see it there; the terminal shows the code to enter. `topik-codemod` escapes control characters and characters that reorder text in the file names and messages it prints, and quotes them correctly in patches. The file label of a diagnostic no longer shows part of a directory name that contains `?` or `#`.
