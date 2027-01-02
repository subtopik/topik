---
"@topik/remark-tags": patch
---

Reject `__proto__`, `prototype`, and `constructor` segments in standalone variable tags and in variable paths inside `if` conditions, when parsing and when writing, to match text-template variable validation.
