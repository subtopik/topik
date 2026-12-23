---
"@topik/remark-tags": patch
---

Preserve trailing ASCII spaces in `tagCodeTemplate` metadata headers by escaping them as `&#x20;` during serialization, and reject `__proto__`, `prototype`, and `constructor` segments in standalone `tagVariable` paths on both parse and write to match text-template variable validation.
