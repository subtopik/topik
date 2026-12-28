---
"@topik/remark-tags": patch
---

Report a tag written directly after a bare URL, such as `https://example.com/{% badge /%}`, when GFM autolink literals are enabled. The tag was silently read as part of the link. The error is `tag-placement-invalid`; write the URL as `<https://example.com/>` or put a space before the tag.
