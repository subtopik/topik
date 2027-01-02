---
"@topik/core": patch
"@topik/cli": patch
---

Report a lone surrogate in YAML, such as `title: "\uD800"`, as an error in its file. Before, it made `compile` and `lint` throw an unclassified error that named no file, and `lint` lost every diagnostic of the other files. It now fails as `frontmatter-invalid`, `config-parse-failed` or `manifest-invalid`, as JSON configurations already did, also in a field that Topik ignores. `compileAssetResources` throws an `AssetCompilationError` for a supplied resource that cannot be written as JSON.
