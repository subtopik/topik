# Local preview protocol

`topik dev` compiles a project, watches its source, and serves the compiled state
to a browser application on the same machine. This page specifies that protocol,
`topik-preview/3`: pairing, the endpoints, the state envelope, the ordering
guarantees, the rules a consumer must follow, and the adapter that loads local
media. Read it when
you build a preview client or use the library's `watch()` API.

Apart from pairing, the protocol is read-only. It does not affect v1 resource
schemas, source writing, or publishing.

## Capability negotiation

A consumer must negotiate the capability before it uses the protocol: request
`GET /health` and require `topik-preview/3` in `capabilities`. A package version or
the presence of Course resources is not sufficient evidence.

`topik-preview/3` replaces `topik-preview/2`. Every endpoint that serves project
content requires a session token from [pairing](#pairing); the state envelope and
the events are unchanged.

`topik-preview/2` replaced `topik-preview/1`. It drops the `courseNavigation`
field, so a client orders Courses by their [lists](#course-order), and the
`sync` and `update` events, so `GET /events` sends only `preview-state`.

## Transport

The CLI binds to `127.0.0.1`. Every endpoint requires a loopback `Host` header and
refuses a browser `Origin` other than the allowed ones.
`topik dev --allow-origin <origins>` selects exact browser origins, separated by
commas; the default is `https://write.subtopik.com`. A response to an allowed
origin carries that origin in `Access-Control-Allow-Origin`.

| Endpoint              | Returns                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `GET /`               | Plain text for a person who opens the server address, with the editor links described below   |
| `GET /health`         | `status`, `version`, `sessionId`, `capabilities: ["topik-preview/3"]`, and `authenticated`    |
| `POST /pair`          | A session token in exchange for the pairing code; see [Pairing](#pairing)                     |
| `GET /resources`      | The current `PreviewState` envelope. The response is not cached.                              |
| `GET /events`         | A server-sent event stream of `preview-state` events, each carrying a complete `PreviewState` |
| `GET /blobs/<digest>` | The bytes of one payload; see [Explicit local media adapter](#explicit-local-media-adapter)   |

`GET /`, `GET /health`, `POST /pair` and `OPTIONS` preflights need no token.
`GET /resources`, `GET /events` and `GET /blobs/<digest>` answer 401 without a
valid one. `authenticated` in `/health` says whether the request carried a token
this server issued.

`GET /resources` and each `preview-state` event carry the same complete envelope.
The event stream sends the current state immediately on connection, including a
current error. There is no event replay and no Last-Event-ID history: the current
complete state supersedes older ones. While a client reads more slowly than states
are published, the server keeps only the newest unsent state for it, so `sequence`
can skip numbers.

On macOS and Windows the dev server reads sources with the weaker portable file
safety and prints one notice; `--file-safety anchored` requires Linux.

### Editor link

At startup `topik dev` prints one link for each allowed origin, with the current
pairing code:

```text
<origin>/connect#port=<port>&code=<code>
```

`GET /` lists the same links without `code`, because any local process can read
it. The link that `--open` and the `o` key open has no `code` either, because
other users of the machine may see the arguments of the program that opens it;
the terminal shows the code to enter. A terminal may pass a printed link that you
click to a program in the same way, so on a shared machine enter the code instead.
`<port>` is the decimal port the server listens on, and `<code>` the eight
digits of the pairing code. The fragment, without its
leading `#`, is form-encoded like a query string, so `URLSearchParams` reads it.
The browser does not send a fragment to the editor's server. An editor that serves
`/connect` reads `port` and `code` from the fragment, connects to
`http://127.0.0.1:<port>`, negotiates the capability with `GET /health` as
described above, and pairs with the code. Without a code, it asks the person for
the one in the terminal. Later versions may add parameters to the fragment, so an
editor ignores parameters it does not know.

The code stays usable until it pairs, so `/connect` removes it from the address
as soon as it has read it, with `history.replaceState(null, "", location.pathname + location.search)`,
and never passes `location.href` with the fragment to analytics, error reporting or
other scripts.

### Pairing

The terminal shows a one-time pairing code of eight digits, printed as
`1234-5678`. An editor exchanges it for a session token:

```http
POST /pair
Content-Type: application/json

{"code": "12345678"}
```

The code may contain the printed dash. Responses carry `Cache-Control: no-store`
and a JSON body:

| Status | Body                                   | Meaning                                                     |
| ------ | -------------------------------------- | ----------------------------------------------------------- |
| 200    | `{"token": "<token>"}`                 | Paired. The token is 43 URL-safe base64 characters          |
| 400    | `{"error": "pairing-request-invalid"}` | The body is not JSON with a string `code`, or exceeds 1 KiB |
| 403    | `{"error": "pairing-code-invalid"}`    | Wrong or already used code                                  |
| 429    | `{"error": "pairing-locked"}`          | Too many wrong codes; `Retry-After` gives the seconds       |

Each code pairs once. After a pairing, the terminal prints a new code and links
for the next editor or tab. After five wrong codes, from any client, the code is
replaced and pairing pauses, from one second up to a minute. After 15 minutes
without a lockout, pauses start again from one second. An unused code does not
expire.

On 403, discard the code and ask the person for the one in the terminal; never
retry it. A code from an old link is spent or belongs to an earlier server, and
retrying it can replace the code the person is about to type.

Send the token with every request as `Authorization: Bearer <token>`. Where the
browser cannot set headers, a `GET` or `HEAD` request to `/events` or
`/blobs/<digest>` may carry it as a single `token` query parameter instead, for
example `new EventSource(origin + "/events?token=" + token)` or a `<video>`
source. Other routes ignore the parameter, because URLs end up in history and
logs.
A request without a valid token receives 401 with
`{"error": "pairing-required"}`, `WWW-Authenticate: Bearer` and the CORS headers,
so the editor can read the status and pair again. `EventSource` does not expose
the status of a failed connection: when the stream errors, request `/health` with
the token and pair again if `authenticated` is false.

Codes and tokens are kept only in memory: a token lasts until the server stops.
When `/health` reports another `sessionId`, the server has restarted, and the
editor pairs again with the new code.

The token grants read access to the person's local content, so keep it in memory
or `sessionStorage` for the tab, never in `localStorage`, cookies or a URL that is
shared or logged.

Chromium-based browsers ask the person before a public site may reach local
addresses (Local Network Access), so the first request to the server can wait on
a permission prompt. A denied permission looks like an unreachable server:
`fetch` rejects and `pairPreview` reports `unreachable`. Tell the person before
the first request that the browser will ask, and on `unreachable` mention both a
stopped `topik dev` and the site permission. The server does not answer the
deprecated `Access-Control-Request-Private-Network` preflight.

`@topik/core/preview` implements the editor side without Node APIs:

```ts
import { pairPreview, parsePreviewConnectFragment, previewServerOrigin } from "@topik/core/preview";

const link = parsePreviewConnectFragment(location.hash);
// Clear the code from the address before any request, so a failed or pending pairing leaves no trace.
history.replaceState(null, "", location.pathname + location.search);
if (link?.code) {
  const origin = previewServerOrigin(link.port);
  const token = await pairPreview({ origin, code: link.code });
  // Keep the token for this tab only: in memory or sessionStorage, not localStorage.
}
```

`pairPreview` throws a `PreviewPairingError` whose `reason` is `code-invalid`,
`locked` (with `retryAfterSeconds`), `unreachable` or `unexpected`.

## Preview state

```ts
import { TOPIK_PREVIEW_PROTOCOL, type PreviewState } from "@topik/core/preview";
```

The `@topik/core/preview` subpath is browser-safe; the main `@topik/core` entry
includes Node APIs.

| Field                | Meaning                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| `protocol`           | Exact string `topik-preview/3`                                                                         |
| `sessionId`          | Random ID for this watcher/server lifetime; changes on restart                                         |
| `sequence`           | Increasing positive safe integer for every published state in this session                             |
| `generation`         | Increasing positive integer on success; `null` before any success                                      |
| `status`             | `compiling`, `ready`, or `error`                                                                       |
| `diagnostics`        | Errors and warnings with ID, message, severity, location and resource; see [Diagnostics](#diagnostics) |
| `omittedDiagnostics` | How many diagnostics did not fit in `diagnostics`; absent when all fit                                 |
| `resources`          | Array of every resource from the last successful generation                                            |
| `payloads`           | Array of every payload descriptor: `path`, `integrity`, `mediaType`, `size`, `assetNames`; no bytes    |

The subpath also exports `Resource`, the union of the schema-generated resource
types that `resources` holds by default. A client that validates each resource
itself can name its own type, as in `PreviewState<ValidatedResource>`; every other
field keeps its type.

## Diagnostics

Each state carries the diagnostics of the compilation it reports: the errors of a
failed one in an `error` state, and the warnings of a successful one in a `ready`
state, so a link that `--links warning` lets through still shows up. A `compiling`
state carries none.

```ts
interface PreviewDiagnostic {
  id: string; // stable, for example "link-page-not-found" or "TOPIK_ASSET_FILE_MISSING"
  message: string; // display text only; match on `id`
  severity?: "error" | "warning";
  location?: { path: string; line?: number; column?: number };
  resource?: { type: string; name: string };
}
```

- `location.path` is relative to the project root, as the CLI prints it, never an
  absolute path. It is the path as written, including spaces and non-ASCII
  letters. A path containing a `:`, a percent-escape such as `%2F`, a control,
  invisible or bidirectional character, or whitespace other than a space has no
  `location`. `line` and `column` start at 1 and are present when known; a
  `column` only with a `line`.
- `resource` names the resource whose source file the diagnostic is in, as of the
  last successful generation. A file that has never compiled, and every
  diagnostic before the first success, has no `resource`.
- Errors come first, each group in compiler order. A state carries at most 100
  (`PREVIEW_DIAGNOSTIC_LIMIT`) and counts the rest in `omittedDiagnostics`.
- Messages are fixed wording per ID, without exception text or authored values.
  A failure Topik cannot classify publishes `compilation-failed` without a
  location.

`topik dev` prints content diagnostics as `path:line:column severity id: message`,
leaving out the column, or the line and column, when they are not known.
A failure that stops compilation, such as an unreadable configuration file or a
missing asset, prints as one line that names the file and the problem, such as
`Compile error: .topik.yaml sources[0] (wiki) wiki.yaml: Configuration file could not be parsed.`

## Atomic generations and ordering

Each compilation publishes a sequence of complete states:

| Moment               | Published state                                                                  |
| -------------------- | -------------------------------------------------------------------------------- |
| A compilation starts | `compiling`                                                                      |
| It succeeds          | `ready`, after all resources and payloads are committed together                 |
| It fails             | `error`, with the previous generation's resources and payloads retained together |

- Every successful compilation advances `generation`, including one that recovers
  to identical output and one that changes only order.
- A deletion is represented by absence from the complete inventory.
- With no prior success, a failure publishes empty inventories and a `null`
  generation. This is a source failure, not an empty project. An initial failure
  does not terminate the server.

Compilations are serialized, and filesystem notifications are coalesced:

- A compilation starts once no notification has arrived for `debounceMs`
  milliseconds.
- Notifications during a running compilation cause one more compilation after it,
  once no notification has arrived for `debounceMs`. While more keep arriving, these
  waits add up to at most ten times `debounceMs`; after that it starts at once.
- A candidate invalidated by a notification during its compilation is discarded
  before publication.
- Closing the watcher prevents pending results from being committed.
- Each compilation reads every source file again, but reuses the parsing,
  validation, analysis and link rewriting of documents whose text and link
  targets are unchanged since the previous compilation. The result is the same
  as a fresh compilation.

### Watched directories

Directories named `node_modules`, `.git`, `.topik` and
`.topik-compilation-{generation,prior}-*` are ignored only below the watched
directory, so a project may itself live inside such a directory. A host with
its own watcher can apply the same rule to each path segment with
`isTopikWatchIgnoredName`.

### Watcher failure

A filesystem watcher failure publishes `error` with diagnostic ID `watch-failed`.
The last successful generation stays available, but updates stop, because watch
coverage is not reliable after the failure. Restart the preview after resolving
the filesystem error; editing source alone does not recover the watcher.

In the library, the underlying filesystem watcher is released immediately, but
you must still call `close()`.

When watching cannot start, for example because the system limit on file watches
is reached, there is no state to publish: `watch()` rejects, and `topik dev` exits
with a message that says so.

## The `watch()` API

`watch()` in `@topik/core` is the in-process producer behind `topik dev`.

- **Resolution.** `watch()` resolves only after the first compilation has
  finished, whether it succeeded or failed, so `watcher.state` is then `ready` or
  `error`, not the initial `compiling` state. The exception is a `signal` aborted
  before the first compilation finishes: `watch()` then resolves with a closed
  watcher whose state may be the initial one.
- **First error.** Events from the first compilation are published before `on()`
  can be called. Pass `onError` to receive its error.
- **Debounce.** `debounceMs` defaults to `DEFAULT_WATCH_DEBOUNCE_MS` (100). It
  must be an integer from 0 to 2147483647, or `watch()` rejects with a
  `RangeError` before it watches anything.
- **State.** `watcher.state` is frozen, and the watcher emits `preview-state` for
  each published state. `watcher.payloads` holds the bytes of each payload in
  `state.payloads`, by path, and is replaced completely before a successful
  state is published.
- **Listeners.** Listener exceptions are isolated: a throwing `preview-state`
  listener does not change compile state or skip other listeners. Its
  error is passed to `error` listeners. Exceptions thrown by `error` listeners
  are dropped.

## Course order

A Course is ordered by its lists, as a Wiki is by its navigation.
`Course.spec.modules` names the Course's modules in reader order, and
`CourseModule.spec.pages` names each module's pages in reader order. Use those
lists; never infer order from array serialization, Map insertion, names, titles
or slugs. Each module and page is listed exactly once, by the parent it names.

## Consumer concurrency rules

The protocol supplies producer state. The host application owns the consumer's
storage, selection, retry, accessibility and connection-epoch policies, and must
follow these rules.

Bind each connection to one session:

1. Bind each connection attempt to a local cancellation epoch.
2. After capability negotiation, bind the epoch to `/health.sessionId`. Accept only
   that session from the epoch's HTTP and SSE callbacks.
3. Reject duplicate or older sequence numbers within a session, including a
   delayed HTTP snapshot that arrives after a newer SSE event.
4. On a different session, retire the connection epoch, abort its requests, close
   its stream and dispose its media. Then reconnect and accept content under a
   fresh binding. Never accept a session switch merely because a delayed old
   callback supplies a different ID.

Validate the whole envelope before replacing storage:

- identity;
- status and generation;
- resource schemas;
- unique type/name keys;
- complete parent references;
- Course lists that name exactly the modules and pages that name their parent;
- matching payload descriptors.

Reject an invalid or incomplete snapshot without partially applying it.

Connectivity and compilation validity are separate. Content retained while the
state is `compiling` or `error`, or while disconnected, must be identified as
stale.

## Explicit local media adapter

The renderer's string `resolveAsset` API rejects arbitrary HTTP and blob URLs, and
authored source cannot opt into local-host access. A host that has accepted a
complete snapshot can create a separate capability that loads that snapshot's
payloads from the producer:

```ts
import { createPreviewAssetAdapter, renderTopikContent } from "@topik/content-react";

const previewAssets = createPreviewAssetAdapter({
  origin: "http://127.0.0.1:50001",
  token,
  snapshot: acceptedState,
});
const content = renderTopikContent(compiledContent, {
  components,
  previewAssets,
  onAssetDiagnostic: showAssetDiagnostic,
});
// On replacing the successful generation or leaving/switching the session:
previewAssets.dispose();
```

`TopikContent` also accepts `previewAssets`. Supply the adapter to the render
call, not just a provider. HTTPS assets go through the ordinary `resolveAsset` and
its validation.

### Adapter lifetime

- Keep one adapter for each accepted successful generation, and retain it while
  that generation is `compiling` or `error`.
- On a new successful generation, unmount or replace the old media render and
  dispose the old adapter.
- A `null` generation cannot create an adapter.
- Disposal aborts requests and revokes object URLs. Late results cannot create
  media.

### What the adapter admits

- Only canonical generated Asset names matched to complete descriptors receive
  local authority.
- The host origin must be an exact HTTP loopback origin, without credentials, path
  or query.
- Local URIs must be exactly `blobs/<64 lowercase hex>`. No arbitrary hosts,
  traversal, redirects or source-supplied URLs are admitted.

### Blob requests

The adapter requests each blob with CORS, the session token as an
`Authorization` header, omitted credentials, redirect rejection and no cache. It
binds each fetch to the snapshot with `?sessionId=<id>&generation=<n>`.

| Request                                               | CLI response                                         |
| ----------------------------------------------------- | ---------------------------------------------------- |
| Bound to the current session and generation           | The payload bytes                                    |
| A `GET` with a single `Range: bytes=…` header         | 206 with that part, or 416 when it lies past the end |
| Bound to an obsolete session or generation            | 409                                                  |
| Without `sessionId` and `generation`                  | The payload bytes                                    |
| For a payload that the current state does not contain | 404                                                  |

Every payload response carries `Accept-Ranges: bytes`. Multiple or malformed
ranges, a `Range` on `HEAD`, and any `If-Range` (payloads carry no validator) are
ignored and return the whole payload. A host that serves payloads itself can
read the range with `parseTopikByteRange(header, size)` and decide
`Content-Disposition: attachment` with `isTopikDownloadOnlyMediaType`, both from
`@topik/core`, as the CLI and the Astro integration do.

### Verification

The adapter verifies the response URL, media type, byte size and SHA-256 before it
creates an object URL. Video is the exception: see [Streamed video](#streamed-video).

- It bounds retained decoded bytes to the advertised size. It cancels as soon as a
  received chunk would exceed that size, or on disposal, and rejects missing or
  truncated streams. `Content-Length` never overrides this byte limit.
- It caches successful and in-flight loads by digest and use within the adapter's
  lifetime. Rejected loads are evicted, so a later remount or revisit can retry
  without replacing the adapter.

### Rendering

- Images and light/dark figures use verified image blobs (PNG, JPEG, GIF, WebP,
  AVIF). SVG and other active media are never admitted inline.
- Video posters use verified image blobs like figures. Video sources stream; see
  [Streamed video](#streamed-video).
- Asset links become buttons that fetch verified bytes and initiate a controlled
  download. They expose no navigation `href`.
- Download object URLs use `application/octet-stream` to prevent active-content
  navigation. The server response carries the advertised type, and the adapter
  verifies it.
- The generated Asset name is the download filename. Original source filenames
  are not part of this feed.
- A pending load shows a status. A fetch failure or a browser image decode
  failure shows an alert, without automatic retry loops. Other content stays
  usable.
- Resolution errors are reported through `onAssetDiagnostic`, so the host can
  explain missing media.

### Streamed video

A video can be far larger than an image, so the adapter does not download and
hash it before playback. Instead:

- A `video.src` slot receives the session- and generation-bound blob URL itself,
  with the session token as its `token` parameter, only for MP4 and WebM
  payloads. Other video types receive no capability.
- The renderer passes `crossOrigin="anonymous"`, so the browser requests the
  video with CORS from the allowed origin, in byte ranges for playback and
  seeking.
- The binding refuses bytes from an obsolete session or generation with 409,
  and the server sends the advertised type with `nosniff`. The bytes are not
  checked against the SHA-256 before the browser plays them.
- A load failure shows the same alert as other preview media. The stream URL is
  never a link, since navigation cannot make a CORS request.
- A poster that fails to load or decode is left out; the video stays.
- The browser makes the stream requests, not the adapter. Redirect rejection,
  cache bypass and abort on disposal apply to verified fetches only. When the
  generation changes, unmount or replace the old player as well as disposing
  the adapter; the producer answers its later requests for the old generation
  with 409.

### Host responsibilities

The browser's Content-Security-Policy must permit `blob:` images, connections
and media from the configured producer. The host owns any browser local-network access
permission and its session-switch presentation.

## Validation and release

Unit tests cover compiler order, order-only publication, deletion, initial/ongoing
failure recovery, in-flight invalidation/close, wire agreement and media boundaries.

`vp run verify:public-packages` also runs a clean packed-CLI Chromium consumer with
allowed-origin image/figure loading, streamed video in ranges, controlled download byte equality, SSE/HTTP
ordering, reconnect, source errors and deletion. Install its browser with
`vp exec playwright install --with-deps chromium` in `packages/content-react`.
An existing Chromium can be selected with `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`.

This upstream verification does not prove a downstream application's end-to-end
acceptance. A compatible published package cohort is a separate adoption
requirement: package publication and downstream dependency and peer adoption are
separate gates.
