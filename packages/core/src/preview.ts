import type { Resource } from "./resource";
import type { AssetPayload } from "./compile/assets";

/** Union of every schema-generated resource type, re-exported for browser consumers. */
export type { Resource } from "./resource";

/** Browser-safe capability and wire types. No filesystem imports at runtime. */
export const TOPIK_PREVIEW_PROTOCOL = "topik-preview/3" as const;
export type PreviewPayloadDescriptor = Omit<AssetPayload, "bytes">;
/** Most diagnostics one state carries; the rest are counted in `omittedDiagnostics`. */
export const PREVIEW_DIAGNOSTIC_LIMIT = 100;
/** Project-relative source position of a diagnostic, as the CLI prints it. */
export interface PreviewDiagnosticLocation {
  /** Root-relative path with `/` separators, never absolute. */
  path: string;
  /** One-based line, when known. */
  line?: number;
  /** One-based column, when known. */
  column?: number;
}
export interface PreviewDiagnostic {
  /** Stable identifier, such as `link-page-not-found`. */
  id: string;
  /** Display wording; not a stable surface. */
  message: string;
  /** `error` blocks the compilation; `warning` is published on `ready` states too. */
  severity?: "error" | "warning";
  location?: PreviewDiagnosticLocation;
  /** Resource whose source the diagnostic is in, when known from the last successful generation. */
  resource?: { type: string; name: string };
}
/**
 * One complete preview snapshot, as sent in each `preview-state` event.
 *
 * `R` is the type of each entry in `resources`. It defaults to {@link Resource}, the union of
 * the schema-generated resource types. A client that validates each received resource itself
 * can pass its own resource type, for example a narrower union, instead of redefining this
 * interface.
 */
export interface PreviewState<R = Resource> {
  protocol: typeof TOPIK_PREVIEW_PROTOCOL;
  sessionId: string;
  sequence: number;
  /** Last successful generation, retained during compiling/error; null before first success. */
  generation: number | null;
  status: "compiling" | "ready" | "error";
  /** At most {@link PREVIEW_DIAGNOSTIC_LIMIT}, errors first. */
  diagnostics: PreviewDiagnostic[];
  /** How many further diagnostics were left out; present only when some were. */
  omittedDiagnostics?: number;
  resources: R[];
  payloads: PreviewPayloadDescriptor[];
}

/** Where an editor's `/connect` page finds the dev server, read from its URL fragment. */
export interface PreviewConnectParameters {
  /** Port of the dev server on `127.0.0.1`. */
  port: number;
  /** One-time pairing code from the link `topik dev` printed, digits only; absent when typed. */
  code?: string;
}

/**
 * Read `#port=<port>&code=<code>` from the fragment of an editor's `/connect` URL. Unknown
 * parameters are ignored. Returns undefined without a valid port; a malformed code is left out,
 * so the editor can ask for it.
 */
export function parsePreviewConnectFragment(hash: string): PreviewConnectParameters | undefined {
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  const port = params.get("port") ?? "";
  if (!/^\d{1,5}$/u.test(port) || Number(port) < 1 || Number(port) > 65535) return undefined;
  const code = (params.get("code") ?? "").replace(/[\s-]/gu, "");
  return /^\d{8}$/u.test(code) ? { port: Number(port), code } : { port: Number(port) };
}

/** The origin an editor uses for every request to the dev server on `port`. */
export function previewServerOrigin(port: number): string {
  // Normalized as URL parsers report it: without the default port 80.
  return new URL(`http://127.0.0.1:${port}`).origin;
}

export type PreviewPairingFailure = "code-invalid" | "locked" | "unreachable" | "unexpected";

/** `pairPreview` could not pair; `reason` says whether to ask again, wait, or check the server. */
export class PreviewPairingError extends Error {
  readonly reason: PreviewPairingFailure;
  /** Seconds to wait before another attempt, when `reason` is `locked`. */
  readonly retryAfterSeconds?: number;

  constructor(reason: PreviewPairingFailure, retryAfterSeconds?: number) {
    super(`Preview pairing failed: ${reason}`);
    this.name = "PreviewPairingError";
    this.reason = reason;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * Exchange the one-time code `topik dev` shows for a session token (`POST /pair`). Send the
 * token as `Authorization: Bearer <token>`, or as the `token` query parameter where the browser
 * cannot set headers (`EventSource`, `<video src>`). A token lasts until the server stops; when
 * `/health` reports another `sessionId`, pair again.
 */
export async function pairPreview(options: {
  origin: string;
  code: string;
  fetch?: typeof globalThis.fetch;
}): Promise<string> {
  const request = options.fetch ?? globalThis.fetch;
  let response: Response;
  try {
    response = await request(`${options.origin}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: options.code }),
      credentials: "omit",
    });
  } catch {
    throw new PreviewPairingError("unreachable");
  }
  if (response.status === 403) throw new PreviewPairingError("code-invalid");
  if (response.status === 429) {
    const header = response.headers.get("Retry-After");
    const retryAfter = header === null ? Number.NaN : Number(header);
    throw new PreviewPairingError(
      "locked",
      Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : undefined,
    );
  }
  const body: unknown = response.ok ? await response.json().catch(() => undefined) : undefined;
  const token = (body as { token?: unknown } | undefined)?.token;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(token)) {
    throw new PreviewPairingError("unexpected");
  }
  return token;
}
