---
"@topik/core": patch
"@topik/cli": patch
---

On Linux, `topik compile` can write its output below a directory that may be entered but not listed, such as a `/home` with mode `0711`. A directory that cannot be opened, for example because permission is denied, is no longer reported as a link collision.
