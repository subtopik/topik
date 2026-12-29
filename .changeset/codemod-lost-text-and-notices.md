---
"@topik/codemod": patch
---

`topik-codemod mintlify` keeps a page unchanged and reports a warning in more cases where converting it would change its content:

- text beside a tag that would become something else on its own line, such as `<Warning>> 100 requests</Warning>` or `<Note>[Default]: true</Note>`
- a component among the text of another component's same-line body, such as `<Note>See <Tip>this</Tip></Note>`
- a component inside a footnote, or inside a list on a page that opens with an unclosed `---`

It also no longer hangs on a component whose attributes span several lines when a list, quote or footnote follows its opening tag.

The package now includes the licenses of the packages whose code it bundles, in `dist/THIRD-PARTY-NOTICES.txt`.
