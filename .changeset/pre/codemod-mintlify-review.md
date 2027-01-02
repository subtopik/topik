---
"@topik/codemod": patch
---

`topik-codemod mintlify` never replaces an existing file when it renames a page, even one that appears while it runs: the run stops, names the file and restores every page. JSX in `.mdx` files that Markdown reads as text, such as `<Tabs.Tab>`, `<>` or a tag with a blank line inside it, now keeps the page unchanged with a warning instead of turning into prose. The fence options `nocopy`, `inline` and `twoslash` are no longer taken for part of a code tab title, and a boolean attribute written as the text `"false"` is converted with a warning.
