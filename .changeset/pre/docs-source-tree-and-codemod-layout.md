---
"@topik/cli": patch
"@topik/codemod": patch
---

Documentation fixes: the source-writing guide names only `readSourceProject` as throwing `SourceTreeError`, since `snapshotSourceTree` is not exported, and the codemod README states that a page whose links to renamed pages are rewritten is written in `topik format` form, with LF line endings and no byte order mark.
