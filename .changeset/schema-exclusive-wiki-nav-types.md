---
"@topik/schema": patch
"@topik/core": patch
---

The types of Wiki tabs and dropdowns now say that an internal one has no `href` and an external one has no `children` or `slug`. Code that tells them apart with `"children" in node` may need `node.children !== undefined` instead. `hasWikiNavChildren`, `isInternalWikiTab`, `isExternalWikiTab`, `isInternalWikiDropdown`, `isExternalWikiDropdown` and `resolveWikiNavigation` treat a property set to `undefined` as absent.
