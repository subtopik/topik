---
"@topik/content": patch
---

Formatting and parsing no longer change some content silently:

- Links to accordions in footnotes, and to headings that share their title, lead to the same place wherever the footnote is written. Generated IDs now number footnotes last, so such an accordion can get another generated ID than before.
- A line that starts with `[x]` or `[ ]` directly after an empty list item keeps that text, and can be formatted.
- `{% #id %}` in the alternative text of an image is kept as text instead of being reduced to `id`.

Text with many underscores inside words in scripts such as Cyrillic or Chinese is no longer refused with `topik-content-limit`. `mailto:` and `tel:` links with invisible characters or characters that change the reading direction are now refused with `link-url-invisible`; percent-encode such a character if you need it. Joiners and soft hyphens, which some words and emoji need, are accepted after the `?`, such as in a subject.
