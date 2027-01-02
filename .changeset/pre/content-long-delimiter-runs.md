---
"@topik/content": patch
"@topik/codemod": patch
---

Content with a very long run of `*` or `_` around text is refused by the parser budget with `topik-content-limit`, in well under a second. Validation previously spent several seconds on a 20 KB run, and four times as long for each doubling, before it refused the same content. Up to two matches of a run of at most four markers, as in `***a***`, count as before.
