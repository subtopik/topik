---
"@topik/core": patch
---

Planning and initializing a Course source resolve a saved reference context once for all the pages that share it, instead of once per page. Planning a large Course is faster; results and diagnostics are unchanged.
