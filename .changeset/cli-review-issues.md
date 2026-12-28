---
"@topik/cli": patch
---

`topik init` and `topik migrate` update `AGENTS.md` when the project directory is given as a symbolic link, instead of failing with a write error.

`topik dev` keeps only the newest preview state for a client that reads `GET /events` slowly, instead of queueing every state in memory. It says to restart when watching the source files fails during the first compile, and rejects `--allow-origin` hosts with an empty label, such as `https://.corp.example`, which no browser origin matches.
