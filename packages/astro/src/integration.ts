import { writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AstroIntegration } from "astro";
import {
  isTopikDownloadOnlyMediaType,
  parseTopikByteRange,
  usesPortableFileReads,
} from "@topik/core";
import {
  assertTopikAssetLoaders,
  collectTopikAssetPayloads,
  collectTopikAssetUrls,
  collectTopikNavigation,
  findTopikAssetPayload,
  hasTopikWikiLoader,
  refreshTopikAssetSnapshots,
  setTopikAssetBase,
  type TopikAssetLoader,
} from "./assets";
import { publishDigestSnapshot, removeDigestSnapshot } from "./publication";

export type { TopikAssetLoader } from "./assets";

export interface TopikOptions {
  /** Topik Guide/Wiki loaders whose complete compiler snapshot is delivered. */
  loaders: readonly TopikAssetLoader[];
}

type DevelopmentServer = Parameters<
  NonNullable<AstroIntegration["hooks"]["astro:server:setup"]>
>[0]["server"];

const PAYLOAD_RELATIVE_PATTERN = /^blobs\/[0-9a-f]{64}$/u;
/** Development snapshots change between compilations; revalidate every request. */
const DEVELOPMENT_CACHE_CONTROL = "no-cache";
/** Production blob paths are content-addressed (`blobs/<sha256>`), so bytes never change. */
const PRODUCTION_CACHE_CONTROL = "public, max-age=31536000, immutable";
/** Mirrors the CLI notice: announced once per build when the weaker portable mode is used. */
export const PORTABLE_PUBLICATION_NOTICE =
  "This platform cannot anchor file access to the output directory, so Topik checks paths and file identity when it writes blobs/. Build only in a workspace you trust.";
const VIRTUAL_SNAPSHOT_ID = "virtual:@topik/astro/asset-snapshot";
const RESOLVED_VIRTUAL_SNAPSHOT_ID = `\0${VIRTUAL_SNAPSHOT_ID}`;
const VIRTUAL_NAVIGATION_ID = "virtual:@topik/astro/navigation";
const RESOLVED_VIRTUAL_NAVIGATION_ID = `\0${VIRTUAL_NAVIGATION_ID}`;
const NAVIGATION_PLUGIN = "@topik/astro:navigation";
/** The free name that `builtTopikNavigation` reads. */
const NAVIGATION_BINDING = "__TOPIK_ASTRO_NAVIGATION__";
const EXTERNAL_PACKAGE_WARNING =
  "@topik/astro is listed as external, so the build cannot embed the wiki navigation and getNavigation() needs the source files at runtime. Remove it from `ssr.external`.";

export function topik(options: TopikOptions): AstroIntegration {
  assertTopikAssetLoaders(options.loaders);
  const loaders = [...options.loaders];
  let base = "/";
  let slashed = false;
  let middleware: URL | undefined;
  /** The payload for a request to exactly `<base>blobs/<sha256>`, with an optional query. */
  const findRequestedPayload = (method: string | undefined, target: string | undefined) => {
    if (method !== "GET" && method !== "HEAD") return undefined;
    const requestPath = target?.split("?", 1)[0];
    if (!requestPath?.startsWith(base)) return undefined;
    const path = requestPath.slice(base.length);
    return PAYLOAD_RELATIVE_PATTERN.test(path) ? findTopikAssetPayload(loaders, path) : undefined;
  };

  return {
    name: "@topik/astro",
    hooks: {
      "astro:config:setup": async ({
        addMiddleware,
        command,
        config,
        createCodegenDir,
        logger,
        updateConfig,
      }) => {
        // The URL parser reads a backslash as a slash, so both are trimmed from the edges.
        const trimmedBase = (config.base ?? "/").replace(/^[\\/]+|[\\/]+$/gu, "");
        // Request paths arrive percent-encoded, so compare and emit the base in the same form.
        // Setting the path keeps `?` and `#` in it instead of starting a query or fragment.
        const normalized = new URL("http://x");
        normalized.pathname = `/${trimmedBase}/`;
        // Dot segments can leave a leading `//`, which a browser would read as another host.
        base = trimmedBase ? normalized.pathname.replace(/^\/+/u, "/") : "/";
        setTopikAssetBase(loaders, base);
        if (command === "dev")
          updateConfig({
            vite: {
              plugins: [
                trailingSlashPlugin(
                  (method, url) => slashed && findRequestedPayload(method, url) !== undefined,
                ),
              ],
            },
          });
        if (command === "build") {
          if (usesPortableFileReads()) logger.warn(PORTABLE_PUBLICATION_NOTICE);
          await removePublishedSnapshot(
            config.output === "server" ? config.build.client : config.outDir,
          );
          const codegenDir = createCodegenDir();
          middleware = new URL("topik-asset-middleware.mjs", codegenDir);
          addMiddleware({ entrypoint: middleware, order: "pre" });
          updateConfig({
            vite: { plugins: [snapshotPlugin(loaders, base), navigationPlugin(loaders)] },
          });
        }
      },
      // Integrations after this one can still change `trailingSlash` during setup.
      "astro:config:done": async ({ config }) => {
        slashed = config.trailingSlash === "always";
        if (middleware)
          await writeFile(middleware, productionMiddlewareSource(base, slashed), {
            encoding: "utf8",
          });
      },
      "astro:build:start": async () => {
        await refreshTopikAssetSnapshots(loaders);
      },
      "astro:build:done": async ({ dir }) => {
        await publishStaticSnapshot(loaders, dir);
      },
      "astro:server:setup": ({ server }) => {
        server.middlewares.use((req, res, next) => {
          const rawTarget = (req as typeof req & { originalUrl?: string }).originalUrl ?? req.url;
          const payload = findRequestedPayload(req.method, rawTarget);
          if (payload === undefined) return next();
          for (const [name, value] of Object.entries(
            assetHeaders(payload.mediaType, payload.size, DEVELOPMENT_CACHE_CONTROL),
          )) {
            res.setHeader(name, value);
          }
          // Ranges apply to GET only; payloads carry no validator, so If-Range never matches.
          const range =
            req.method === "GET" && req.headers["if-range"] === undefined
              ? parseTopikByteRange(req.headers.range, payload.size)
              : undefined;
          if (range === "unsatisfiable") {
            res.statusCode = 416;
            res.setHeader("Content-Range", `bytes */${payload.size}`);
            res.removeHeader("Content-Length");
            res.end();
            return;
          }
          if (range !== undefined) {
            res.statusCode = 206;
            res.setHeader("Content-Length", String(range.end - range.start + 1));
            res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${payload.size}`);
            res.end(Buffer.from(payload.bytes.subarray(range.start, range.end + 1)));
            return;
          }
          res.end(req.method === "HEAD" ? undefined : Buffer.from(payload.bytes));
        });
      },
    },
  };
}

/**
 * With `trailingSlash: "always"`, Astro's development server rejects asset URLs before the
 * integration's handler runs. Astro's check also precedes Vite's host check, so moving the handler
 * ahead of it would skip that check. Instead, add the slash that Astro expects; the handler reads
 * the unchanged `originalUrl`.
 */
function trailingSlashPlugin(isAsset: (method?: string, url?: string) => boolean) {
  return {
    name: "@topik/astro:trailing-slash",
    configureServer: {
      // Astro puts its check at the front in its own returned function, so run after that one.
      order: "post" as const,
      handler(server: DevelopmentServer) {
        return () => {
          server.middlewares.stack.unshift({
            route: "",
            handle: (req: IncomingMessage, _res: ServerResponse, next: () => void) => {
              if (isAsset(req.method, req.url)) req.url = req.url?.replace(/(?=\?|$)/u, "/");
              next();
            },
          });
        };
      },
    },
  };
}

function assetHeaders(mediaType: string, size: number, cacheControl: string) {
  return {
    "Cache-Control": cacheControl,
    "Content-Length": String(size),
    "Content-Type": mediaType,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    ...(isTopikDownloadOnlyMediaType(mediaType) ? { "Content-Disposition": "attachment" } : {}),
  };
}

function snapshotPlugin(loaders: readonly TopikAssetLoader[], base: string) {
  return {
    name: "@topik/astro:asset-snapshot",
    resolveId(id: string) {
      return id === VIRTUAL_SNAPSHOT_ID ? RESOLVED_VIRTUAL_SNAPSHOT_ID : undefined;
    },
    load(id: string) {
      if (id !== RESOLVED_VIRTUAL_SNAPSHOT_ID) return undefined;
      const records = collectTopikAssetPayloads(loaders).map((payload) => [
        `${base}${payload.path}`,
        payload.mediaType,
        payload.size,
        Buffer.from(payload.bytes).toString("base64"),
        // Decided at build time with core's rule; the middleware does not import core.
        isTopikDownloadOnlyMediaType(payload.mediaType),
      ]);
      const urls = [...collectTopikAssetUrls(loaders)];
      return `const decode = (value) => Uint8Array.from(atob(value), (character) => character.charCodeAt(0));\nexport const topikAssetPayloads = new Map(${JSON.stringify(records)}.map(([path, mediaType, size, bytes, attachment]) => [path, { bytes: decode(bytes), mediaType, size, attachment }]));\nexport const topikAssetUrls = new Map(${JSON.stringify(urls)});\n`;
    },
  };
}

/**
 * Bind the compiled navigation in the bundled loader module itself. A global set by the middleware
 * would come too late for `getStaticPaths()` and be shared by every built site in one process.
 */
function navigationPlugin(loaders: readonly TopikAssetLoader[]) {
  const collect = () => collectTopikNavigation(loaders);
  let collectors = [collect];
  let warnOnce: (message: string) => void = () => {};
  return {
    name: NAVIGATION_PLUGIN,
    api: { collect },
    // A site can register several integrations, but the loader module takes one binding. Each one
    // collects for itself: it may come from another copy of this package.
    configResolved(config: {
      plugins: readonly { name: string; api?: unknown }[];
      logger: { warnOnce(message: string): void };
      environments: Record<string, { resolve: { external?: true | string[] } }>;
    }) {
      warnOnce = (message) => config.logger.warnOnce(message);
      collectors = config.plugins
        .filter((plugin) => plugin.name === NAVIGATION_PLUGIN)
        .map((plugin) => (plugin.api as { collect: typeof collect }).collect);
      if (!hasTopikWikiLoader(loaders)) return;
      for (const { resolve } of Object.values(config.environments)) {
        // An explicit entry wins over `noExternal`.
        if (Array.isArray(resolve.external) && resolve.external.includes("@topik/astro"))
          warnOnce(EXTERNAL_PACKAGE_WARNING);
      }
    },
    // Only a bundled loader module can carry the navigation, also in Astro's own environments.
    configEnvironment(name: string) {
      return name === "client" ? undefined : { resolve: { noExternal: ["@topik/astro"] } };
    },
    resolveId(id: string) {
      return id === VIRTUAL_NAVIGATION_ID ? RESOLVED_VIRTUAL_NAVIGATION_ID : undefined;
    },
    load(id: string) {
      if (id !== RESOLVED_VIRTUAL_NAVIGATION_ID) return undefined;
      const records = new Map(
        collectors
          .flatMap((collector) => collector())
          .map((record) => [JSON.stringify([record.name, record.sourceRoot]), record]),
      );
      const names = [...records.values()].map((record) => record.name);
      // Not an error: directories that stay the same in the built site still tell the wikis apart.
      for (const name of new Set(names.filter((name, index) => names.indexOf(name) !== index)))
        warnOnce(
          `Several wikis use the loader name ${JSON.stringify(name)}. If bundling changes their directories, as with \`import.meta.url\`, getNavigation() fails in the built site. Give each topikWikiLoader its own name.`,
        );
      return `export default ${JSON.stringify([...records.values()])};\n`;
    },
    transform(code: string) {
      if (!code.includes(`typeof ${NAVIGATION_BINDING}`)) return undefined;
      if (code.includes(`import ${NAVIGATION_BINDING} `)) return undefined;
      // Imports are hoisted; after the code, this one moves no source position.
      return {
        code: `${code}\nimport ${NAVIGATION_BINDING} from ${JSON.stringify(VIRTUAL_NAVIGATION_ID)};\n`,
        map: null,
      };
    },
  };
}

function productionMiddlewareSource(base: string, slashed: boolean): string {
  return `import { topikAssetPayloads, topikAssetUrls } from ${JSON.stringify(VIRTUAL_SNAPSHOT_ID)};
globalThis[Symbol.for("@topik/astro/runtime-asset-urls")] = topikAssetUrls;
// With trailingSlash "always", Astro redirects to the form with a slash before middleware runs.
const pattern = /^\\/blobs\\/[0-9a-f]{64}${slashed ? "\\/?" : ""}$/u;
// The same parser as topik dev, embedded because this module does not import core.
const parseByteRange = ${parseTopikByteRange.toString()};
export async function onRequest(context, next) {
  const request = context.request;
  if (request.method !== "GET" && request.method !== "HEAD") return next();
  const pathname = new URL(request.url).pathname;
  const base = ${JSON.stringify(base)};
  if (!pathname.startsWith(base) || !pattern.test("/" + pathname.slice(base.length))) return next();
  const payload = topikAssetPayloads.get(pathname.replace(/\\/$/u, ""));
  if (payload === undefined) return next();
  const headers = {
    "Accept-Ranges": "bytes",
    "Cache-Control": ${JSON.stringify(PRODUCTION_CACHE_CONTROL)},
    "Content-Type": payload.mediaType,
    "X-Content-Type-Options": "nosniff",
    ...(payload.attachment ? { "Content-Disposition": "attachment" } : {}),
  };
  // Ranges apply to GET only; payloads carry no validator, so If-Range never matches.
  const range =
    request.method === "GET" && !request.headers.has("if-range")
      ? parseByteRange(request.headers.get("range") ?? undefined, payload.size)
      : undefined;
  if (range === "unsatisfiable")
    return new Response(null, { status: 416, headers: { ...headers, "Content-Range": "bytes */" + payload.size } });
  if (range !== undefined)
    return new Response(payload.bytes.subarray(range.start, range.end + 1), {
      status: 206,
      headers: {
        ...headers,
        "Content-Length": String(range.end - range.start + 1),
        "Content-Range": "bytes " + range.start + "-" + range.end + "/" + payload.size,
      },
    });
  return new Response(request.method === "HEAD" ? null : payload.bytes, {
    headers: { ...headers, "Content-Length": String(payload.size) },
  });
}
`;
}

async function publishStaticSnapshot(
  loaders: readonly TopikAssetLoader[],
  outputDirectory: URL,
): Promise<void> {
  const payloads = collectTopikAssetPayloads(loaders);
  await publishDigestSnapshot(
    outputDirectory,
    payloads.map((payload) => {
      if (!PAYLOAD_RELATIVE_PATTERN.test(payload.path)) {
        throw new TypeError("Topik compiler payload path is not canonical");
      }
      return {
        bytes: payload.bytes,
        digest: payload.path.slice("blobs/".length),
      };
    }),
  );
}

async function removePublishedSnapshot(outputDirectory: URL): Promise<void> {
  await removeDigestSnapshot(outputDirectory);
}
