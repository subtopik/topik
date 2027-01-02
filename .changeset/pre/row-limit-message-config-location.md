---
"@topik/content": patch
"@topik/core": patch
"@topik/cli": patch
---

The diagnostic for a presented code block with too many rows names the real limit, 10000, instead of 20000. `compileWiki` with a `configFile` in a subdirectory reports that path as the `location` of a `config-invalid` error when two navigation entries read the same source, as it already does for a schema error, instead of the bare file name. The content README and the templates guide shipped with the CLI list `youtube` among the components whose `title` and `caption` accept text templates.
