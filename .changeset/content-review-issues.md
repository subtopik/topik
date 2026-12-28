---
"@topik/content": patch
---

Formatting and asset rewriting no longer refuse three kinds of valid content: a heading that contains a line ending directly after a paragraph or table in a list item, text that starts the document with U+FEFF, and a code node whose language and metadata are both empty strings. Formatting such a heading in a list with blank lines between its items no longer needs a second pass to settle.

External links and images accept zero-width joiners, non-joiners and soft hyphens after the host, as in Persian Wikipedia addresses. Cards now refuse the same invisible and bidirectional characters in external URLs as links do, with the new diagnostic `link-url-invisible`; percent-encode the character to keep it. The message of `TOPIK_EXTERNAL_REFERENCE_UNSAFE` names invisible characters as a cause.
