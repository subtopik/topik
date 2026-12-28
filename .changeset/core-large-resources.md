---
"@topik/core": patch
"@topik/cli": patch
---

Compile every document that the content limits accept. A page over about 350,000 Chinese or Japanese characters, or with a very long code block full of tabs or quotes, failed with "Compiled inventory is incomplete" once its JSON was larger than 1 MiB. That limit now applies to Assets only; other resources may take 24 MiB. A resource over it, which in a project can only be a Wiki with a very large navigation, fails with the new error `resource-too-large` at its source file. Earlier versions of the CLI do not recognize output with a resource over 1 MiB as their own and refuse to replace it.
