---
"@topik/core": patch
---

Missing link targets that compiled without a diagnostic now report `link-page-not-found`:

- a card on a Course page whose `href` names no declared page, including root-relative application URLs and downloads
- a relative link or card in a Guide without a Markdown extension, such as `./missing` or `./missing.pdf`

Guides still accept root-relative application URLs such as `/account`.
