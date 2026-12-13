// The preview-assets entry must not import @topik/content, whose compiler would then load with it.
// This mirrors isTopikGeneratedAssetName; preview-assets.test.ts keeps the two in agreement.
/** @internal */
export const previewGeneratedAssetName = /^auto-v1-[a-z2-7]{51}[aq]$/u;

/** @internal Same admission as `isTopikGeneratedAssetName` from `@topik/content`. */
export function isPreviewGeneratedAssetName(value: unknown): value is string {
  return typeof value === "string" && previewGeneratedAssetName.test(value);
}

export interface PreviewAssetInventory {
  sessionId: string;
  generation: number | null;
  resources: readonly { type: string; name: string; spec: unknown }[];
  payloads: readonly {
    path: string;
    integrity: string;
    mediaType: string;
    size: number;
    assetNames: readonly string[];
  }[];
}
/** Opaque host capability. Only createPreviewAssetAdapter can create an admitted adapter. */
export interface PreviewAssetAdapter {
  /** Abort pending loads and revoke all object URLs when replacing a snapshot/session. */
  dispose(): void;
}
type Slot =
  | "image.src"
  | "figure.src"
  | "figure.darkSrc"
  | "video.src"
  | "video.poster"
  | "link.href";
interface Entry {
  path: string;
  integrity: string;
  mediaType: string;
  size: number;
}
interface AdapterState {
  entries: Map<string, Entry>;
  load(name: string, slot: Slot): Promise<string>;
  active(): boolean;
}
const adapters = new WeakMap<PreviewAssetAdapter, AdapterState>();
const tokens = new WeakMap<object, { name: string; slot: Slot; state: AdapterState }>();
const imageTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
const videoTypes = new Set(["video/mp4", "video/webm"]);

/** Whether a payload of this media type may fill a slot: downloads take any payload. */
function admitsMediaType(slot: Slot, mediaType: string): boolean {
  if (slot === "link.href") return true;
  return (slot === "video.src" ? videoTypes : imageTypes).has(mediaType);
}

/**
 * Bind a validated successful preview inventory to one exact loopback producer origin. `token`
 * is the session token from pairing with `topik dev` (`POST /pair`); every payload request
 * sends it.
 */
export function createPreviewAssetAdapter(options: {
  origin: string;
  token: string;
  snapshot: PreviewAssetInventory;
}): PreviewAssetAdapter {
  const origin = new URL(options.origin);
  if (
    origin.origin !== options.origin ||
    origin.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw new Error("Invalid preview origin");
  const { token } = options;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(token))
    throw new Error("Invalid preview session token");
  const { snapshot } = options;
  if (
    !/^[a-zA-Z0-9-]{1,128}$/u.test(snapshot.sessionId) ||
    !Number.isSafeInteger(snapshot.generation) ||
    snapshot.generation === null ||
    snapshot.generation < 1
  )
    throw new Error("A successful preview generation is required");
  // Copy only verified values. Later mutation of caller-owned JSON cannot widen authority.
  const assets = new Map<string, Entry>();
  const names = new Set<string>();
  for (const resource of snapshot.resources) {
    if (resource.type !== "Asset") continue;
    if (
      !isPreviewGeneratedAssetName(resource.name) ||
      names.has(resource.name) ||
      !resource.spec ||
      typeof resource.spec !== "object"
    )
      throw new Error("Invalid preview Asset inventory");
    names.add(resource.name);
    const spec = resource.spec as Record<string, unknown>;
    // HTTPS Assets continue to use the ordinary resolver and authored URL policy.
    if (typeof spec.uri === "string" && spec.uri.startsWith("https://")) continue;
    if (
      typeof spec.uri !== "string" ||
      !/^blobs\/[0-9a-f]{64}$/u.test(spec.uri) ||
      spec.integrity !== `sha256:${spec.uri.slice(6)}` ||
      typeof spec.mediaType !== "string" ||
      !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/u.test(spec.mediaType) ||
      !Number.isSafeInteger(spec.size) ||
      (spec.size as number) < 0
    )
      throw new Error("Invalid local preview Asset");
    assets.set(resource.name, {
      path: spec.uri,
      integrity: spec.integrity as string,
      mediaType: spec.mediaType,
      size: spec.size as number,
    });
  }
  const paths = new Set<string>();
  const covered = new Set<string>();
  for (const payload of snapshot.payloads) {
    if (
      paths.has(payload.path) ||
      !/^blobs\/[0-9a-f]{64}$/u.test(payload.path) ||
      !payload.assetNames.length
    )
      throw new Error("Invalid preview payload inventory");
    paths.add(payload.path);
    for (const name of payload.assetNames) {
      const asset = assets.get(name);
      if (
        !asset ||
        covered.has(name) ||
        asset.path !== payload.path ||
        asset.integrity !== payload.integrity ||
        asset.mediaType !== payload.mediaType ||
        asset.size !== payload.size
      )
        throw new Error("Preview payload does not match Asset inventory");
      covered.add(name);
    }
  }
  if (covered.size !== assets.size) throw new Error("Incomplete preview payload inventory");
  const sessionId = snapshot.sessionId;
  const generation = snapshot.generation;
  const controller = new AbortController();
  const urls = new Set<string>();
  const pending = new Map<string, Promise<string>>();
  function blobUrl(entry: Entry): URL {
    const url = new URL(`/${entry.path}`, origin);
    url.searchParams.set("sessionId", sessionId);
    url.searchParams.set("generation", String(generation));
    return url;
  }
  const state: AdapterState = {
    entries: assets,
    active: () => !controller.signal.aborted,
    load(name, slot) {
      const entry = assets.get(name);
      if (!entry || controller.signal.aborted || !admitsMediaType(slot, entry.mediaType))
        return Promise.reject(new Error("Preview media unavailable"));
      // Video streams from the producer in ranges instead of loading whole into memory. The
      // session and generation binding refuses stale bytes; the browser never runs them.
      // <video> cannot send headers, so its URL carries the session token.
      if (slot === "video.src") {
        const url = blobUrl(entry);
        url.searchParams.set("token", token);
        return Promise.resolve(url.href);
      }
      // Download blobs are inert even for active media; never expose them as navigation hrefs.
      const download = slot === "link.href";
      const key = `${entry.path}/${download ? "download" : "image"}`;
      let promise = pending.get(key);
      if (!promise) {
        promise = (async () => {
          const url = blobUrl(entry);
          const response = await fetch(url, {
            headers: { Authorization: `Bearer ${token}` },
            mode: "cors",
            credentials: "omit",
            redirect: "error",
            cache: "no-store",
            signal: controller.signal,
          });
          if (
            !response.ok ||
            response.redirected ||
            response.url !== url.href ||
            response.headers.get("content-type") !== entry.mediaType
          ) {
            void response.body?.cancel().catch(() => {});
            throw new Error("Preview media response was invalid");
          }
          const bytes = await readPreviewBytes(response, entry.size, controller.signal);
          const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
            .map((byte) => byte.toString(16).padStart(2, "0"))
            .join("");
          if (
            bytes.byteLength !== entry.size ||
            `sha256:${digest}` !== entry.integrity ||
            controller.signal.aborted
          )
            throw new Error("Preview media response was stale or invalid");
          const objectUrl = URL.createObjectURL(
            new Blob([bytes], { type: download ? "application/octet-stream" : entry.mediaType }),
          );
          urls.add(objectUrl);
          return objectUrl;
        })().catch((error: unknown) => {
          // A later attempt must never be removed by an older rejected request.
          if (pending.get(key) === promise) pending.delete(key);
          throw error;
        });
        pending.set(key, promise);
      }
      return promise;
    },
  };
  const adapter = Object.freeze({
    dispose() {
      controller.abort();
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
      pending.clear();
    },
  });
  adapters.set(adapter, state);
  return adapter;
}

/** @internal Unforgeable per-slot capability; never derived from authored URLs or props. */
export function previewAssetToken(
  adapter: PreviewAssetAdapter | undefined,
  name: string,
  slot: Slot,
): object | undefined {
  const state = adapter && adapters.get(adapter);
  const entry = state?.entries.get(name);
  if (!state?.active() || !entry || !admitsMediaType(slot, entry.mediaType)) return;
  const token = Object.freeze({});
  tokens.set(token, { name, slot, state });
  return token;
}
/** @internal */
export function getPreviewAssetToken(value: unknown) {
  return value && typeof value === "object" ? tokens.get(value) : undefined;
}

/** Bound decoded response bytes, independent of absent, compressed or misleading headers. */
async function readPreviewBytes(response: Response, expectedSize: number, signal: AbortSignal) {
  if (!response.body) throw new Error("Preview media response has no byte stream");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let complete = false;
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    // Cancellation must not delay rejection if a stream's cancellation itself stalls.
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (value.byteLength > expectedSize - size)
        throw new Error("Preview media response exceeds its advertised size");
      if (value.byteLength > 0) {
        chunks.push(value.slice());
        size += value.byteLength;
      }
    }
    if (size !== expectedSize) throw new Error("Preview media response size was invalid");
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    complete = true;
    return bytes;
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!complete) cancel();
    reader.releaseLock();
  }
}
