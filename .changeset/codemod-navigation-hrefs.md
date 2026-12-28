---
"@topik/codemod": patch
---

`topik-codemod mintlify` no longer writes a `wiki.yaml` that Topik refuses because of one link or page path. A tab or dropdown link with raw characters that a browser escapes, such as `https://example.com/日本語`, is written percent-encoded and keeps its target. A link that is still not a valid URL, such as one with `%zz`, a raw `|` or a second `#`, and a page path over 512 characters are left out with a warning.
