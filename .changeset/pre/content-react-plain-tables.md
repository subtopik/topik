---
"@topik/content-react": patch
---

`renderTopikMarkdown` and `renderTopikContent` without a table component render a plain HTML table with its column alignment. They previously left out the `table`, `tr`, `th` and `td` elements, which browsers discard and which made hydration fail.
