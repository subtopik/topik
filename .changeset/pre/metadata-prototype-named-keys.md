---
"@topik/core": patch
---

Source planning adds or removes a label, or any other metadata mapping key, whose name is also a member of `Object.prototype`, such as `constructor` or `toString`. Such a change to a mapping that already had entries failed with `source-validation-failed`.
