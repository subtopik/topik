import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { boolean, command, positional, string } from "@drizzle-team/brocli";
import {
  CompileError,
  DEFAULT_FILE_SAFETY,
  isTopikDownloadOnlyMediaType,
  parseTopikByteRange,
  watch,
  type FileSafety,
  TOPIK_PREVIEW_PROTOCOL,
  type LinkValidationPolicy,
  type PreviewState,
  type Watcher,
} from "@topik/core";

import { version } from "../../package.json";

import { printDiagnostics, printPreviewWarnings } from "../diagnostics";
import { formatPublicCliError, PublicCliError, withProjectPlatformRequirement } from "../errors";
import { fileSafetyOption, notePortableReads } from "../file-safety";
import { isInteractive, openBrowser, style } from "../terminal";
import { formatPairingCode, Pairing } from "./pairing";

const DEV_HOST = "127.0.0.1";
const DEFAULT_ALLOWED_ORIGIN = "https://write.subtopik.com";
const REQUEST_VARY_HEADERS = "Origin, Sec-Fetch-Site";
/** Largest `POST /pair` body read; a pairing request is a few dozen bytes. */
const PAIR_BODY_LIMIT = 1024;

function sendSSE(res: ServerResponse, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function handleResources(
  watcher: Watcher,
  res: ServerResponse,
  corsHeaders: Record<string, string>,
) {
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...corsHeaders,
  });
  res.end(JSON.stringify(watcher.state));
}

function handleEvents(watcher: Watcher, res: ServerResponse, corsHeaders: Record<string, string>) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    ...corsHeaders,
  });

  // Each state is complete, so a client that reads slowly needs only the newest one. Queueing
  // every state would hold a copy of the whole project for each edit.
  let waiting: PreviewState | undefined;
  const onState = (state: PreviewState) => {
    if (res.writableNeedDrain) waiting = state;
    else sendSSE(res, "preview-state", state);
  };
  const onDrain = () => {
    if (waiting === undefined) return;
    const state = waiting;
    waiting = undefined;
    sendSSE(res, "preview-state", state);
  };
  onState(watcher.state);
  watcher.on("preview-state", onState);
  res.on("drain", onDrain);
  res.on("close", () => {
    watcher.off("preview-state", onState);
    res.off("drain", onDrain);
  });
}

function handleAssetPayload(
  watcher: Watcher,
  rawPathname: string,
  method: "GET" | "HEAD",
  rangeHeader: string | undefined,
  res: ServerResponse,
  corsHeaders: Record<string, string>,
): boolean {
  if (!rawPathname.startsWith("/blobs/")) {
    return false;
  }

  const relativePath = rawPathname.slice(1);
  if (!/^blobs\/[0-9a-f]{64}$/u.test(relativePath)) {
    res.writeHead(404, corsHeaders);
    res.end();
    return true;
  }

  const payload = watcher.payloads.get(relativePath);
  if (payload === undefined) {
    res.writeHead(404, corsHeaders);
    res.end();
    return true;
  }

  const contentType = payload.mediaType;
  const headers = {
    "Content-Type": contentType,
    ...corsHeaders,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    ...(isTopikDownloadOnlyMediaType(contentType) ? { "Content-Disposition": "attachment" } : {}),
  };
  const range = parseTopikByteRange(rangeHeader, payload.size);
  if (range === "unsatisfiable") {
    res.writeHead(416, { ...headers, "Content-Range": `bytes */${payload.size}` });
    res.end();
    return true;
  }
  if (range !== undefined) {
    res.writeHead(206, {
      ...headers,
      "Content-Length": String(range.end - range.start + 1),
      "Content-Range": `bytes ${range.start}-${range.end}/${payload.size}`,
    });
    res.end(payload.bytes.subarray(range.start, range.end + 1));
    return true;
  }
  res.writeHead(200, { ...headers, "Content-Length": String(payload.size) });
  res.end(method === "HEAD" ? undefined : payload.bytes);

  return true;
}

function normalizeAllowedOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PublicCliError("browser-origin-invalid");
  }

  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.origin === "null" ||
    // Origins match exactly, so a wildcard host would never match a request.
    url.hostname.includes("*") ||
    // Nor would a host with an empty label, such as `.example.com`; one final dot is valid.
    /^\.|\.\./u.test(url.hostname) ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new PublicCliError("browser-origin-invalid");
  }

  return url.origin;
}

/**
 * Parse `--allow-origin`: one origin, or several separated by commas. Each must be an exact
 * HTTP(S) origin; duplicates collapse and an empty entry is refused.
 */
function normalizeAllowedOrigins(value: string): string[] {
  const origins = value.split(",").map((entry) => {
    const trimmed = entry.trim();
    if (trimmed === "") throw new PublicCliError("browser-origin-invalid");
    return normalizeAllowedOrigin(trimmed);
  });
  return [...new Set(origins)];
}

/**
 * The editor page that connects to this server. The port, and in the terminal the pairing code,
 * travel in the URL fragment, which the browser never sends to the editor's server.
 */
export function editorConnectUrl(origin: string, port: number, code?: string): string {
  return `${origin}/connect#port=${port}${code === undefined ? "" : `&code=${code}`}`;
}

function isAllowedHost(host: string | undefined, port: number): boolean {
  if (!host) return false;

  const normalizedHost = host.toLowerCase();
  if (
    normalizedHost === `localhost:${port}` ||
    normalizedHost === `127.0.0.1:${port}` ||
    normalizedHost === `[::1]:${port}`
  ) {
    return true;
  }

  return (
    port === 80 &&
    (normalizedHost === "localhost" || normalizedHost === "127.0.0.1" || normalizedHost === "[::1]")
  );
}

function isLoopbackAddress(address: string): boolean {
  return address === "127.0.0.1" || address === "::1";
}

function getCorsHeaders(
  origin: string | undefined,
  allowedOrigins: readonly string[],
): Record<string, string> {
  return origin !== undefined && allowedOrigins.includes(origin)
    ? { "Access-Control-Allow-Origin": origin, Vary: REQUEST_VARY_HEADERS }
    : { Vary: REQUEST_VARY_HEADERS };
}

function rejectRequest(res: ServerResponse) {
  res.writeHead(403, { "Content-Type": "text/plain", Vary: REQUEST_VARY_HEADERS });
  res.end("Forbidden");
}

/** Plain-text answer for a person who opens the server address itself. */
function handleRoot(
  res: ServerResponse,
  port: number,
  allowedOrigins: readonly string[],
  corsHeaders: Record<string, string>,
) {
  // Any local process can read this page, so it never carries the pairing code.
  const links = allowedOrigins.map((origin) => editorConnectUrl(origin, port));
  res.writeHead(200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...corsHeaders,
  });
  res.end(
    `This is the topik preview server. It serves your local content to the editor.\n\nOpen the editor, then enter the pairing code shown in the terminal:\n${links.map((link) => `  ${link}\n`).join("")}`,
  );
}

/** Routes that browsers request without a way to set headers: `EventSource` and `<video src>`. */
function acceptsQueryToken(pathname: string): boolean {
  return pathname === "/events" || pathname.startsWith("/blobs/");
}

/**
 * The session token of a request: an `Authorization: Bearer` header, or a `token` query
 * parameter on GET and HEAD to `/events` and `/blobs/`, the browser requests that cannot set
 * headers (`EventSource`, `<video src>`). URLs end up in history and logs, so every other route
 * takes the header only.
 */
function requestToken(req: IncomingMessage, url: URL): string | undefined {
  const authorization = req.headers.authorization;
  if (authorization !== undefined) {
    const match = /^Bearer ([A-Za-z0-9_-]{1,128})$/u.exec(authorization);
    return match?.[1];
  }
  if (req.method !== "GET" && req.method !== "HEAD") return undefined;
  if (!acceptsQueryToken(url.pathname)) return undefined;
  const tokens = url.searchParams.getAll("token");
  return tokens.length === 1 ? tokens[0] : undefined;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string>,
): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

/** Read a small request body, or undefined when it is larger than `limit` bytes. */
function readBody(req: IncomingMessage, limit: number): Promise<string | undefined> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on("end", () => resolveBody(tooLarge ? undefined : Buffer.concat(chunks).toString("utf8")));
    req.on("error", rejectBody);
  });
}

async function handlePair(
  req: IncomingMessage,
  res: ServerResponse,
  pairing: Pairing,
  corsHeaders: Record<string, string>,
): Promise<void> {
  const body = await readBody(req, PAIR_BODY_LIMIT).catch(() => undefined);
  let code: unknown;
  try {
    code = body === undefined ? undefined : (JSON.parse(body) as { code?: unknown })?.code;
  } catch {
    code = undefined;
  }
  if (typeof code !== "string") {
    sendJson(res, 400, { error: "pairing-request-invalid" }, corsHeaders);
    return;
  }
  const result = pairing.pair(code);
  if (result.status === "paired") {
    sendJson(res, 200, { token: result.token }, corsHeaders);
  } else if (result.status === "locked") {
    sendJson(
      res,
      429,
      { error: "pairing-locked" },
      {
        ...corsHeaders,
        "Retry-After": String(result.retryAfterSeconds),
        // Not a CORS-safelisted header: without this, a browser editor cannot read it.
        "Access-Control-Expose-Headers": "Retry-After",
      },
    );
  } else {
    sendJson(res, 403, { error: "pairing-code-invalid" }, corsHeaders);
  }
}

function createRequestHandler(
  watcher: Watcher,
  getPort: () => number,
  allowedOrigins: readonly string[],
  pairing: Pairing,
) {
  return (req: IncomingMessage, res: ServerResponse) => {
    if (!isAllowedHost(req.headers.host, getPort())) {
      rejectRequest(res);
      return;
    }

    const origin = req.headers.origin;
    const fetchSite = req.headers["sec-fetch-site"];
    if (
      (origin !== undefined && !allowedOrigins.includes(origin)) ||
      (origin === undefined &&
        fetchSite !== undefined &&
        fetchSite !== "same-origin" &&
        fetchSite !== "none")
    ) {
      rejectRequest(res);
      return;
    }

    const corsHeaders = getCorsHeaders(origin, allowedOrigins);

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        ...corsHeaders,
        "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, Range",
      });
      res.end();
      return;
    }

    const requestTarget = req.url ?? "/";
    let url: URL;
    try {
      url = new URL(requestTarget, `http://localhost:${getPort()}`);
    } catch {
      res.writeHead(400, {
        "Content-Type": "text/plain",
        ...corsHeaders,
      });
      res.end("Bad Request");
      return;
    }

    if (req.method === "GET" && url.pathname === "/") {
      handleRoot(res, getPort(), allowedOrigins, corsHeaders);
      return;
    }

    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        ...corsHeaders,
      });
      res.end(
        JSON.stringify({
          status: "ok",
          version,
          capabilities: [TOPIK_PREVIEW_PROTOCOL],
          sessionId: watcher.state.sessionId,
          authenticated: pairing.verify(requestToken(req, url)),
        }),
      );
      return;
    }

    if (url.pathname === "/pair") {
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "method-not-allowed" }, { ...corsHeaders, Allow: "POST" });
        return;
      }
      void handlePair(req, res, pairing, corsHeaders);
      return;
    }

    // Everything past this point serves project content and needs a paired session.
    if (!pairing.verify(requestToken(req, url))) {
      sendJson(
        res,
        401,
        { error: "pairing-required" },
        {
          ...corsHeaders,
          "WWW-Authenticate": "Bearer",
        },
      );
      return;
    }

    if (req.method === "GET" && url.pathname === "/resources") {
      handleResources(watcher, res, corsHeaders);
      return;
    }

    if (req.method === "GET" && url.pathname === "/events") {
      handleEvents(watcher, res, corsHeaders);
      return;
    }

    // Opt-in identity binding prevents stale clients reading from a restarted producer.
    if (
      url.pathname.startsWith("/blobs/") &&
      (url.searchParams.has("sessionId") || url.searchParams.has("generation"))
    ) {
      if (
        url.searchParams.getAll("sessionId").length !== 1 ||
        url.searchParams.getAll("generation").length !== 1 ||
        url.searchParams.get("sessionId") !== watcher.state.sessionId ||
        url.searchParams.get("generation") !== String(watcher.state.generation)
      ) {
        res.writeHead(409, { ...corsHeaders, "Cache-Control": "no-store" });
        res.end();
        return;
      }
    }
    const queryOffset = requestTarget.indexOf("?");
    const rawPathname = queryOffset === -1 ? requestTarget : requestTarget.slice(0, queryOffset);
    if (
      (req.method === "GET" || req.method === "HEAD") &&
      handleAssetPayload(
        watcher,
        rawPathname,
        req.method,
        // Ranges apply to GET only. Payload responses carry no validator, so a conditional
        // If-Range cannot match and the whole payload follows (RFC 9110).
        req.method === "GET" && req.headers["if-range"] === undefined
          ? req.headers.range
          : undefined,
        res,
        corsHeaders,
      )
    ) {
      return;
    }

    res.writeHead(404, {
      "Content-Type": "text/plain",
      ...corsHeaders,
    });
    res.end("Not Found");
  };
}

export interface StartedDevServer {
  port: number;
  /** Browser origins allowed to connect, in the order given. */
  allowedOrigins: readonly string[];
  /** Pairing for this run: the current one-time code and the session tokens it issued. */
  pairing: Pairing;
  server: Server;
  watcher: Watcher;
  close: () => Promise<void>;
}

/** @internal */
export async function startDevServer(options: {
  dir: string;
  port: number;
  allowOrigin?: string;
  links?: LinkValidationPolicy;
  fileSafety?: FileSafety;
  /** @internal Clock for the pairing lockout, for tests. */
  now?: () => number;
}): Promise<StartedDevServer> {
  const dir = resolve(options.dir);
  const allowedOrigins = normalizeAllowedOrigins(options.allowOrigin ?? DEFAULT_ALLOWED_ORIGIN);
  await assertSourceDirectory(dir);

  const fileSafety = options.fileSafety ?? DEFAULT_FILE_SAFETY;
  // Once per run: every recompilation uses the same mode.
  notePortableReads(fileSafety);
  console.log("Watching content for changes...");
  let started = false;
  const initialErrors: Error[] = [];
  const watcher: Watcher = await watch({
    dir,
    validation: { links: options.links ?? "error" },
    fileSafety,
    // Registered before the initial compile so its failure is reported too.
    onError: (error) => {
      // Held until the state, which tells a watch failure from a compile error, is available.
      if (!started) initialErrors.push(error);
      // A watch failure is reported from the state, which tells the user to restart.
      else if (watchFailureMessage(watcher.state) === undefined) reportWatchError(error);
    },
  }).catch((error: unknown) => {
    // Compile errors go to `onError`; `watch()` rejects only when watching cannot start.
    throw new PublicCliError("dev-watch-failed", { cause: error });
  });
  started = true;
  // No later edit can make this platform readable: stop instead of serving an error state.
  const platformFailure = initialErrors
    .map(withProjectPlatformRequirement)
    .find((error) => error instanceof PublicCliError);
  if (platformFailure !== undefined) {
    await watcher.close();
    throw platformFailure;
  }
  // Errors arrive through onError; each new generation, with its warnings, from the state.
  let reportedGeneration: number | null = null;
  const reportGeneration = (state: PreviewState) => {
    if (state.status !== "ready" || state.generation === reportedGeneration) return;
    reportedGeneration = state.generation;
    console.log(`Compiled ${state.resources.length} resources`);
    printPreviewWarnings(state);
  };
  let watchFailureReported = false;
  const reportWatchFailure = (state: PreviewState) => {
    const message = watchFailureMessage(state);
    if (message === undefined || watchFailureReported) return;
    watchFailureReported = true;
    console.error(message);
  };
  const reportState = (state: PreviewState) => {
    reportGeneration(state);
    reportWatchFailure(state);
  };
  // Emptied, because `onError` keeps the array for as long as the server runs.
  const reportable = initialErrors.splice(0);
  if (watchFailureMessage(watcher.state) === undefined) reportable.forEach(reportWatchError);
  reportState(watcher.state);
  watcher.on("preview-state", reportState);

  let activePort = options.port;
  // Each code is used once; the next one is printed so another editor or tab can pair.
  const pairing = new Pairing({
    now: options.now,
    onCodeChange: (code, reason) => {
      console.log(formatPairingUpdate({ code, reason, port: activePort, allowedOrigins }));
    },
  });
  const server = createServer(
    createRequestHandler(watcher, () => activePort, allowedOrigins, pairing),
  );

  try {
    await new Promise<void>((resolveListening, rejectListening) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.off("listening", onListening);
        rejectListening(
          new PublicCliError(
            error.code === "EADDRINUSE" ? "dev-port-in-use" : "dev-server-listen-failed",
            { cause: error },
          ),
        );
      };
      const onListening = () => {
        server.off("error", onError);
        const address = server.address();
        if (!address || typeof address === "string" || !isLoopbackAddress(address.address)) {
          server.close(() => {
            rejectListening(new Error("Dev server did not bind to a loopback address"));
          });
          return;
        }
        activePort = address.port;
        resolveListening();
      };

      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(options.port, DEV_HOST);
    });
  } catch (error) {
    await watcher.close();
    throw error;
  }

  let closePromise: Promise<void> | undefined;

  return {
    port: activePort,
    allowedOrigins,
    pairing,
    server,
    watcher,
    close: () => {
      closePromise ??= (async () => {
        const serverClosed = server.listening
          ? new Promise<void>((resolveClosed, rejectClosed) => {
              server.close((error) => {
                if (error) rejectClosed(error);
                else resolveClosed();
              });
              server.closeAllConnections();
            })
          : Promise.resolve();

        await Promise.all([serverClosed, watcher.close()]);
      })();

      return closePromise;
    },
  };
}

/** Core's fixed message for lost watch coverage, after which edits no longer recompile. */
function watchFailureMessage(state: PreviewState): string | undefined {
  return state.diagnostics.find((diagnostic) => diagnostic.id === "watch-failed")?.message;
}

/**
 * Print compile failures to the local terminal. The preview protocol omits source
 * paths, but the person running the dev server needs the located diagnostics.
 */
function reportWatchError(error: Error): void {
  if (error instanceof CompileError) {
    console.error("Compile error:");
    printDiagnostics(error.diagnostics);
    return;
  }
  console.error("Compile error:", formatPublicCliError(withProjectPlatformRequirement(error)));
}

async function assertSourceDirectory(dir: string): Promise<void> {
  const info = await stat(dir).catch(() => undefined);
  if (info?.isDirectory() !== true) throw new PublicCliError("dev-source-access-failed");
}

export const dev = command({
  name: "dev",
  desc: "Start a development server on 127.0.0.1 that watches for content changes",
  options: {
    dir: positional("dir").desc("Project directory containing .topik.yaml").default("."),
    port: string("port").alias("p").desc("Port to listen on").default("50001"),
    allowOrigin: string("allow-origin").desc(
      `Browser origins allowed to connect, separated by commas (default: ${DEFAULT_ALLOWED_ORIGIN})`,
    ),
    open: boolean("open").desc("Open the editor in the default browser").default(false),
    links: string("links")
      .desc("How unresolved wiki links and local guide fragments are handled")
      .enum("error", "warning", "off")
      .default("error"),
    fileSafety: fileSafetyOption(),
  },
  handler: async (options) => {
    const port = parseDevPort(options.port);
    const dir = resolve(options.dir);

    const runningServer = await startDevServer({
      dir,
      port,
      allowOrigin: options.allowOrigin,
      links: options.links as LinkValidationPolicy,
      fileSafety: options.fileSafety,
    });
    const interactive = isInteractive();
    console.log(
      formatDevBanner({
        port: runningServer.port,
        allowedOrigins: runningServer.allowedOrigins,
        code: runningServer.pairing.code,
        interactive,
      }),
    );

    const openEditor = () => void openEditorPage(runningServer);
    if (options.open) openEditor();

    const shutdownHandlers = installShutdownHandlers(runningServer);
    if (interactive) {
      installShortcuts({
        input: process.stdin,
        onOpen: openEditor,
        onQuit: shutdownHandlers.shutdown,
        onHelp: () => console.log(formatShortcutHelp()),
      });
    }
  },
});

/**
 * @internal Open the editor for a running server. Other users of the machine may see the opener's
 * arguments, so the link leaves out the pairing code and the terminal says which one to enter.
 * The code is read on each open, because each is used once.
 */
export async function openEditorPage(
  running: Pick<StartedDevServer, "allowedOrigins" | "port"> & { pairing: { code: string } },
  open: (url: string) => Promise<boolean> = openBrowser,
): Promise<void> {
  const origin = running.allowedOrigins[0]!;
  console.log(
    `Opening the editor. Enter the pairing code there: ${formatPairingCode(running.pairing.code)}`,
  );
  if (await open(editorConnectUrl(origin, running.port))) return;
  console.log(
    `Could not open a browser. Open ${editorConnectUrl(origin, running.port, running.pairing.code)}`,
  );
}

/** @internal The startup lines: where to open the editor and where the server listens. */
export function formatDevBanner(options: {
  port: number;
  allowedOrigins: readonly string[];
  code: string;
  interactive: boolean;
}): string {
  const lines = [
    "",
    `  ${style(["bold", "green"], "topik dev")} ${style("dim", `v${version}`)}`,
    "",
    ...formatEditorLinks(options),
    `  ${label("Preview server:")}${style("cyan", `http://127.0.0.1:${options.port}`)} ${style("dim", "(this machine only)")}`,
    "",
  ];
  if (options.interactive) lines.push(`  ${formatShortcutHelp()}`, "");
  return lines.join("\n");
}

const label = (text: string) => style("bold", text.padEnd(17));

function formatEditorLinks(options: {
  port: number;
  allowedOrigins: readonly string[];
  code: string;
}): string[] {
  return [
    ...options.allowedOrigins.map(
      (origin) =>
        `  ${label("Open in editor:")}${style("cyan", editorConnectUrl(origin, options.port, options.code))}`,
    ),
    `  ${label("Pairing code:")}${style("bold", formatPairingCode(options.code))}`,
  ];
}

/** @internal The lines printed when the pairing code is replaced. */
export function formatPairingUpdate(options: {
  code: string;
  reason: "paired" | "locked";
  port: number;
  allowedOrigins: readonly string[];
}): string {
  const heading =
    options.reason === "paired"
      ? "Editor paired. To pair another editor or tab, use the new code:"
      : "Too many wrong pairing codes. Pairing paused briefly; the code has changed:";
  return ["", `  ${heading}`, ...formatEditorLinks(options), ""].join("\n");
}

function formatShortcutHelp(): string {
  return style("dim", "press o + enter to open the editor, q + enter to quit");
}

/**
 * @internal Read one-letter commands, one per line, while the server runs. Line input leaves
 * the terminal in its normal mode, so Ctrl+C still sends SIGINT to the shutdown handlers.
 */
export function installShortcuts(options: {
  input: Readable;
  onOpen: () => void;
  onQuit: () => void;
  onHelp: () => void;
}): () => void {
  const lines = createInterface({ input: options.input, terminal: false });
  lines.on("line", (line) => {
    const key = line.trim().toLowerCase();
    if (key === "o") options.onOpen();
    else if (key === "q") options.onQuit();
    else if (key === "h") options.onHelp();
  });
  return () => lines.close();
}

/** @internal Parse a `--port` value strictly: decimal digits only, 0 to 65535. */
export function parseDevPort(value: string): number {
  const port = /^\d{1,5}$/u.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(port) || port > 65535) {
    throw new PublicCliError("dev-port-invalid");
  }
  return port;
}

const SHUTDOWN_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * @internal Close the server once, on the first shutdown signal or `shutdown()` call, then
 * exit. `uninstall` removes the signal handlers.
 */
export function installShutdownHandlers(
  runningServer: Pick<StartedDevServer, "close">,
  exit: (code: number) => void = (code) => process.exit(code),
): { shutdown: () => void; uninstall: () => void } {
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    runningServer.close().then(
      () => exit(0),
      (error: unknown) => {
        console.error(formatPublicCliError(error));
        exit(1);
      },
    );
  };
  for (const signal of SHUTDOWN_SIGNALS) process.once(signal, shutdown);
  return {
    shutdown,
    uninstall: () => {
      for (const signal of SHUTDOWN_SIGNALS) process.off(signal, shutdown);
    },
  };
}
