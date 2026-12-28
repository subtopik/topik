---
"@topik/core": patch
"@topik/cli": patch
---

Compile a Wiki with up to 32 levels of navigation, as documented. From 16 nested groups it failed with "Configuration file could not be parsed." The nesting limit of configurations, `TOPIK_MANIFEST_LIMITS.maxDepth`, is now 68 and counts the same in YAML and JSON. A source configuration over a nesting limit fails with the new reason `nested-too-deeply`, and the message names the navigation limit.
