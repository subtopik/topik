---
"@topik/core": patch
"@topik/cli": patch
---

Compilation and lint no longer hide invalid content behind another problem. `compileWiki`, `compileCourse` and `compileGuides` report the content error on a page that others link to, instead of only a missing page. When two sources declare the same page identity, lint also reports the content errors of the later source.
