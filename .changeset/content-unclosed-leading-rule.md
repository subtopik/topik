---
"@topik/content": patch
---

A document that opens with `---` and has no closing fence keeps its lists, block quotes and footnotes. They were previously parsed as plain paragraphs, and `topik format` wrote them back with their markers escaped.
