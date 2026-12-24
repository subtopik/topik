---
"@topik/content": patch
---

A document that starts with a byte order mark is no longer refused with `topik-content-limit` for ordinary inline code in a long paragraph, and a paragraph that starts with a reference and an escaped colon, such as `[note]\: text`, can be formatted and rewritten. YouTube playlist and live-channel embed URLs are refused with `topik-youtube-src`, content over the data limit no longer also reports `topik-extension-failed`, and `writeDocument` accepts code nodes whose `lang` or `meta` is an empty string.
