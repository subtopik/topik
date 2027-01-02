---
"@topik/core": patch
---

Bound the time and memory that unusual inputs can take. A Markdown file over 4 MiB fails with the new error `document-too-large` instead of being read whole. Wiki navigation nested more than 32 levels is reported as an error by `validateResources` and `parseWikiConfig` instead of overflowing the stack. Configurations and frontmatter with very many keys, and assets with long runs of spaces or names, are now read in linear time.
