---
"@topik/remark-tags": patch
---

Code templates whose language starts with `~` are written with matching fences when `~` is the fence marker. Previously the opening fence absorbed the start of the language and the output could not be parsed again.
