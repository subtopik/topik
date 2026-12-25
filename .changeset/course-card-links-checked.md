---
"@topik/core": patch
---

A card on a Course page whose `href` names no declared page reports `link-page-not-found`, as a card on a Wiki page does. It was previously accepted, and the source path stayed in the compiled output. This includes root-relative application URLs and downloads: link to those with a full URL or a Markdown download link, or set the link policy to `warning` or `off`.
