---
"@topik/content": patch
---

A list in a footnote that ends with an empty item can be formatted when another list follows it, such as `*` and `-` on consecutive lines. This was refused with `topik-write-failed`. A blank line after such a list no longer makes it loose.
