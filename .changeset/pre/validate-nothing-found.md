---
"@topik/cli": patch
---

`topik validate` exits with status 1 when it finds no resources to validate, instead of passing for an empty or wrong directory. It also names the symbolic links it skips, on stderr or as `skippedSymlinks` in the `--json` report.
