---
"@topik/cli": patch
"@topik/core": patch
"@topik/content-react": patch
---

`topik dev` now requires pairing, so only an editor you pair can read your local content. The preview protocol is `topik-preview/3`.

At startup the terminal prints a one-time pairing code of eight digits (`Pairing code: 1234-5678`), and each `Open in editor` link carries it: `<origin>/connect#port=<port>&code=<code>`. `GET /` lists the links without the code. Each code pairs once; after a pairing the terminal prints a new code and links for the next editor or tab. After five wrong codes the code is replaced and pairing pauses, from one second up to a minute; after 15 minutes without a lockout, pauses start again from one second.

Editor contract:

- `POST /pair` with `{"code": "12345678"}` (a dash is accepted) returns 200 `{"token": "<43 URL-safe base64 characters>"}`; 403 `{"error": "pairing-code-invalid"}` for a wrong or used code; 429 `{"error": "pairing-locked"}` with `Retry-After` (exposed to CORS); 400 `{"error": "pairing-request-invalid"}` for a malformed body.
- On 403, discard the code and ask the person for the one in the terminal; never retry it. Wrong codes count across all clients, so retrying an old link's code can replace the code the person is about to type.
- Send the token as `Authorization: Bearer <token>`. Where the browser cannot set headers, a `GET` or `HEAD` to `/events` or `/blobs/<digest>` may carry it as a single `token` query parameter, for example `EventSource(origin + "/events?token=" + token)`. Other routes, including `/resources` and `/health`, ignore the parameter.
- `/connect` removes the code from the address with `history.replaceState` right after reading it, and keeps the fragment out of analytics and error reports. Keep the token in memory or `sessionStorage` for the tab, never in `localStorage`, cookies or shared URLs.
- Chromium may show a Local Network Access permission prompt before the first request to `127.0.0.1`. A denied permission looks like an unreachable server (`pairPreview` reports `unreachable`), so tell the person to expect the prompt, and on `unreachable` mention both a stopped `topik dev` and the site permission.
- `GET /resources`, `GET /events` and `GET /blobs/<digest>` answer 401 `{"error": "pairing-required"}` with `WWW-Authenticate: Bearer` and CORS headers without a valid token. `GET /`, `GET /health`, `POST /pair` and preflights need none.
- `GET /health` reports `capabilities: ["topik-preview/3"]` and `authenticated`. `EventSource` cannot expose a 401, so when the stream errors, check `authenticated` with the token and pair again if it is false. Tokens live in memory only: when `sessionId` changes, the server restarted, and the editor pairs again.

`@topik/core/preview` adds `parsePreviewConnectFragment`, `previewServerOrigin`, `pairPreview` and `PreviewPairingError`, which implement the editor side without Node APIs. `createPreviewAssetAdapter` in `@topik/content-react` takes a required `token`: it sends it as an `Authorization` header on payload fetches and as the `token` parameter of video URLs.
