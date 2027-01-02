---
"@topik/cli": patch
---

`topik format` refuses a project whose `.topik.yaml` is a symbolic link instead of rewriting every Markdown file below it, and `topik validate` reads large directories without exhausting the open-file limit. `topik dev` rejects `--allow-origin` hosts that contain `*` and says to restart when watching the source files fails while it is running, and `topik migrate` keeps the executable bits of `AGENTS.md`.
