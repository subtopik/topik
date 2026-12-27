---
"@topik/core": patch
---

Source planning accepts edits to a nested YAML block that ends in a comment line, such as a commented-out page at the end of a module's `pages`. Deleting or extending such a module, Person or Wiki group was refused with `shared-scope-denied` or `source-validation-failed`, because the edit also took the indentation of the line after the comment.
