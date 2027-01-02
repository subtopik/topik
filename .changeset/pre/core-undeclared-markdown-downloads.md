---
"@topik/core": patch
"@topik/cli": patch
---

A link to a Markdown file that is not a declared page is never packaged as a download. With `--links warning` or `--links off`, compilation previously published the whole file as an Asset, for example an unlisted draft. The link now stays as written, and `warning` still reports it.
