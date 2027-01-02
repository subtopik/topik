---
"@topik/cli": patch
---

`topik validate` reports a resource file that is not valid UTF-8 (`resource-encoding-invalid`) instead of validating it with the malformed bytes replaced, so such a file that passed before now fails. On Linux, it reports resource files and directories whose names are not valid UTF-8 (`resource-name-invalid`) instead of possibly reading another file twice and never checking the first.
