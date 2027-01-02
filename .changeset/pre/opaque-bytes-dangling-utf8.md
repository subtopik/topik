---
"@topik/core": patch
---

A binary file of an unrecognized format is no longer refused as active content because the inspected bytes happen to end in an incomplete UTF-8 sequence. Bytes that are not UTF-8 text before that sequence are an opaque download, as other undecodable bytes already were. Text that is valid up to a cut-off final character is still refused.
