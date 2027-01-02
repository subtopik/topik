---
"@topik/core": patch
---

- `readPortableAssetFile` and `compileAssetResources` refuse a root that is a symbolic link when its path ends with a slash or `/.` too.
- Removing the last metadata field keeps the final line breaks of a block scalar (`|+`) before it.
- When several resources share a Markdown file, a link warning in the preview names the resource whose link is broken. Other messages about a shared file name no resource.
