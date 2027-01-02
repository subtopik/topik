---
"@topik/schema": patch
---

Harden the `Wiki` navigation `sourcePath` pattern against `U+2028`/`U+2029` line separators. Replacing the `.*` negative lookaheads with segment-by-segment matching prevents inputs such as `a\u2028/../etc/passwd`, `a\u2029//b`, and `a\u2028/` from bypassing traversal, empty-segment, and trailing-slash checks while preserving valid filenames including internal spaces.
