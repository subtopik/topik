---
"@topik/cli": patch
---

Walk every intermediate directory component with `lstat` in non-Linux `replaceFile` (before reading and again before renaming) and reject unsafe path segments, closing a symlink traversal gap when formatting nested files on macOS and Windows.
