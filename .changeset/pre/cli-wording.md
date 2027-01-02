---
"@topik/cli": patch
"@topik/codemod": patch
---

`topik compile --out-dir ""` reports that `--out-dir` must not be an empty string instead of a sentence that read as a demand for a non-empty directory. `topik-codemod mintlify --help` describes the output as Topik content tags, the term the documentation uses, instead of directives.
