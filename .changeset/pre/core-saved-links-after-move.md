---
"@topik/core": patch
---

`planSourceUpdates` keeps the target of a saved Wiki or Course link when its document has moved since. A relative link such as `b.md` could previously change silently to a guide that has the same name beside the new location. When such a link names a folder with a landing page from another source, the plan is refused with `reference-unrepresentable`.
