---
"@topik/schema": patch
"@topik/core": patch
---

- The Wiki schema refuses navigation with more than 32 nested `children` lists, as documented and as `validateResources` does. Validators no longer run out of stack on deeper values.
- `validateResources` checks long Wiki navigation in linear time. It reports errors for the kind of list the navigation is (tabs, dropdowns or sidebar entries), not for the other kinds too.
