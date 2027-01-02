---
"@topik/cli": patch
---

`topik dev` now prints where to go: an `Open in editor` link for each allowed browser origin, and the preview server address with a note that it listens on 127.0.0.1 only. Opening the server address itself returns the links, without the pairing code, as plain text instead of `Not Found`. `--allow-origin` accepts several origins separated by commas, for example the public editor and a self-hosted one. `--open` opens the first editor link in the default browser, and in a terminal `o` and Enter opens it while `q` and Enter stops the server.

An editor that serves `/connect` reads `port` and the pairing `code` from the URL fragment with `URLSearchParams`, connects to `http://127.0.0.1:<port>`, negotiates `topik-preview/3` with `GET /health`, and ignores fragment parameters it does not know. The pairing change in this release describes the protocol.
