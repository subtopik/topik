---
"@topik/core": patch
"@topik/cli": patch
---

Fix smaller problems in compilation, watching and source updates:

- A directory below a nested collection that cannot be read fails with the new ID `directory-read-failed` at the directory's own path. Before, the failure was unclassified and named only the collection's configuration, or an absolute path. A directory that disappears while it is listed fails with the reason `changed-during-read`, so its guides are not dropped silently. A directory that an `exclude` pattern such as `drafts/**` covers completely is no longer read.
- `watch()` and `topik dev` wait for `debounceMs` without notifications before they compile again after an edit during a compilation. A change to many files no longer causes a series of compilations of half-written files. While edits keep arriving, these waits end after ten times `debounceMs` in all.
- Source updates can edit the metadata of a Markdown file whose frontmatter lines end with a lone CR, and keep the file's line endings.
