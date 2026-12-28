import { execFile } from "node:child_process";
import {
  access,
  appendFile,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vite-plus/test";

const execFileAsync = promisify(execFile);
const ASTRO_CLI = join(import.meta.dirname, "../node_modules/.bin/astro");
const WORKSPACE_NODE_MODULES = join(import.meta.dirname, "../node_modules");
const TOPIK_ASTRO_SOURCE = pathToFileURL(join(import.meta.dirname, "index.ts")).href;
const PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000000500010d0a2db40000000049454e44ae426082",
  "hex",
);
const PDF_BYTES = Buffer.from("%PDF-1.7\nmanual\n");
const OPAQUE_BYTES = Buffer.from("plain notes\n");

describe("Astro production Asset delivery", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  test("a real static build materializes deduplicated Guide and Wiki compiler payloads", async () => {
    const root = await createFixture();

    await buildFixture(root);
    roots.push(root);

    const digestDir = join(root, "dist/blobs");
    const digests = await readdir(digestDir);
    expect(digests).toHaveLength(2);
    const outputBytes = await Promise.all(
      digests.map((digest) => readFile(join(digestDir, digest))),
    );
    expect(outputBytes.some((bytes) => bytes.equals(PNG_BYTES))).toBe(true);
    expect(outputBytes.some((bytes) => bytes.equals(PDF_BYTES))).toBe(true);
    expect(await pathExists(join(root, "dist/assets/sha256"))).toBe(false);

    const html = await readFile(join(root, "dist/index.html"), "utf8");
    expect(html.match(/href="\/blobs\/[0-9a-f]{64}"/gu)).toHaveLength(4);
    expect(html).not.toContain("/assets/sha256/");
    expect(html).not.toContain("hero.png");
    expect(html).not.toContain("manual.pdf");
    expect(
      navigationSlugs(await readFile(join(root, "dist/navigation/index.html"), "utf8")),
    ).toEqual(["intro"]);
    // The route exists only if `getStaticPaths()` saw the navigation.
    expect(await readFile(join(root, "dist/pages/intro/index.html"), "utf8")).toContain("intro");
  }, 15_000);

  test.each([false, true])(
    "a deployed server reads its navigation from the build, without the source (two integrations=%s)",
    async (separate) => {
      const root = await createFixture({ server: true, secondWiki: "other-wiki", separate });
      roots.push(root);
      expect(await buildFixture(root)).not.toContain("Several wikis use the loader name");
      await rm(join(root, "content"), { recursive: true });

      const page = await fetchNavigation(root);
      expect(page.status).toBe(200);
      expect(navigationSlugs(await page.text())).toEqual(
        separate ? ["intro", "second", "copied"] : ["intro", "second"],
      );
    },
    15_000,
  );

  test("two built sites in one process keep their own navigation", async () => {
    const [first, second] = await Promise.all([
      createFixture({ server: true }),
      createFixture({ server: true }),
    ]);
    roots.push(first, second);
    await writeFile(
      join(second, "content/wiki/wiki.yaml"),
      "id: docs\ntitle: Docs\nnavigation:\n  - type: page\n    slug: other\n    source: intro\n",
    );
    await Promise.all([buildFixture(first), buildFixture(second)]);

    const slugs = [];
    for (const root of [first, second, first])
      slugs.push(navigationSlugs(await (await fetchNavigation(root)).text()));
    expect(slugs).toEqual([["intro"], ["other"], ["intro"]]);
  }, 30_000);

  test("a deployed server refuses to guess between wikis that share a loader name", async () => {
    const root = await createFixture({ server: true, secondWiki: "production-wiki" });
    roots.push(root);
    expect(await buildFixture(root)).toContain(
      'Several wikis use the loader name "production-wiki"',
    );

    // Astro logs the error, which names the loader, and answers with an error page.
    expect((await fetchNavigation(root)).status).toBe(500);
  }, 15_000);

  test.each([
    ["guidesLoader, wikiLoader", true],
    ["guidesLoader", false],
  ])(
    "a build warns that an external package cannot carry navigation (%s: %s)",
    async (loaders, warns) => {
      const root = await createFixture({ server: true });
      roots.push(root);
      const config = join(root, "astro.config.mjs");
      await writeFile(
        config,
        (await readFile(config, "utf8"))
          .replace(
            "defineConfig({",
            'defineConfig({ vite: { ssr: { external: ["@topik/astro"] } },',
          )
          .replace("loaders: [guidesLoader, wikiLoader]", `loaders: [${loaders}]`),
      );

      const log = await buildFixture(root);
      expect(log.includes("@topik/astro is listed as external")).toBe(warns);
    },
    15_000,
  );

  test.each([false, true])(
    "deployment base prefixes assets in a real build (server=%s)",
    async (server) => {
      const root = await createFixture({ server, base: "/docs/" });
      roots.push(root);
      await buildFixture(root);
      const runtime = server
        ? ((await import(
            `${pathToFileURL(join(root, "dist/server/entry.mjs")).href}?base=${Date.now()}`
          )) as { fetch: (request: Request) => Promise<Response> })
        : undefined;
      const html = runtime
        ? await (await runtime.fetch(new Request("http://example.test/docs/"))).text()
        : await readFile(join(root, "dist/index.html"), "utf8");
      const urls = [...html.matchAll(/href="(\/docs\/blobs\/[0-9a-f]{64})"/gu)].map(
        (match) => match[1],
      );
      expect(urls).toHaveLength(4);
      for (const url of new Set(urls)) {
        const bytes = await readFile(
          join(root, server ? "dist/client" : "dist", url.slice("/docs/".length)),
        );
        expect(bytes.equals(PNG_BYTES) || bytes.equals(PDF_BYTES)).toBe(true);
        if (runtime) {
          const response = await runtime.fetch(new Request(`http://example.test${url}`));
          expect(response.status).toBe(200);
          expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
          const head = await runtime.fetch(
            new Request(`http://example.test${url}`, { method: "HEAD" }),
          );
          expect(head.status).toBe(200);
          expect((await head.arrayBuffer()).byteLength).toBe(0);
          for (const invalid of [
            url.slice("/docs".length),
            url.replace("/docs/", "/docs-other/"),
            `${url}/`,
          ]) {
            expect((await runtime.fetch(new Request(`http://example.test${invalid}`))).status).toBe(
              404,
            );
          }
        }
      }
    },
    15_000,
  );

  test("a non-ASCII deployment base serves assets from a real server build", async () => {
    const root = await createFixture({ server: true, base: "/döcs" });
    roots.push(root);
    await buildFixture(root);
    const serverModule = (await import(
      `${pathToFileURL(join(root, "dist/server/entry.mjs")).href}?non-ascii=${Date.now()}`
    )) as { fetch: (request: Request) => Promise<Response> };
    const page = await serverModule.fetch(new Request("http://example.test/döcs/"));
    expect(page.status).toBe(200);
    const urls = [...(await page.text()).matchAll(/href="([^"]+\/blobs\/[0-9a-f]{64})"/gu)].map(
      (match) => match[1],
    );
    expect(urls).toHaveLength(4);
    for (const url of new Set(urls)) {
      // Request encodes its URL, so the raw spelling is the same request as the emitted one.
      for (const spelling of [url, decodeURI(url)]) {
        const response = await serverModule.fetch(new Request(`http://example.test${spelling}`));
        expect(response.status).toBe(200);
        const bytes = Buffer.from(await response.arrayBuffer());
        expect(bytes.equals(PNG_BYTES) || bytes.equals(PDF_BYTES)).toBe(true);
      }
      expect(url).toMatch(/^\/d%C3%B6cs\/blobs\//u);
    }
  }, 15_000);

  test.each([
    ["always", "/"],
    ["always", "/docs"],
    ["never", "/docs"],
  ] as const)(
    "a real server build serves emitted asset URLs with trailingSlash=%s and base=%s",
    async (trailingSlash, base) => {
      const root = await createFixture({ server: true, base, trailingSlash });
      roots.push(root);
      await buildFixture(root);
      const server = (await import(
        `${pathToFileURL(join(root, "dist/server/entry.mjs")).href}?slash`
      )) as { fetch: (request: Request) => Promise<Response> };
      const send = (path: string, init?: RequestInit) =>
        server.fetch(new Request(`http://example.test${path}`, init));
      const prefix = base === "/" ? "/" : `${base}/`;
      const html = await (await send(trailingSlash === "always" ? prefix : base)).text();
      const urls = new Set(
        [...html.matchAll(/href="([^"]*\/blobs\/[^"]*)"/gu)].map((match) => match[1]),
      );
      expect(urls.size).toBe(2);
      for (const url of urls) {
        expect(url.slice(prefix.length)).toMatch(/^blobs\/[0-9a-f]{64}$/u);
        const bytes = await readFile(join(root, "dist/client", url.slice(prefix.length)));

        // Astro redirects to its preferred form before any middleware runs.
        const [served, redirected] =
          trailingSlash === "always" ? [`${url}/`, url] : [url, `${url}/`];
        for (const [method, status] of [
          ["GET", 301],
          ["HEAD", 308],
        ] as const) {
          const redirect = await send(`${redirected}?v=1`, { method });
          expect(redirect.status).toBe(status);
          expect(redirect.headers.get("location")).toBe(`${served}?v=1`);
        }

        const get = await send(`${served}?v=1`);
        expect(get.status).toBe(200);
        expect(Buffer.from(await get.arrayBuffer())).toEqual(bytes);
        const head = await send(served, { method: "HEAD" });
        expect(head.status).toBe(200);
        expect((await head.arrayBuffer()).byteLength).toBe(0);
        for (const response of [get, head]) {
          expect(response.headers.get("content-length")).toBe(String(bytes.byteLength));
          expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
          expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        }
        const ranged = await send(served, { headers: { range: "bytes=0-3" } });
        expect(ranged.status).toBe(206);
        expect(Buffer.from(await ranged.arrayBuffer())).toEqual(bytes.subarray(0, 4));
      }

      const slash = trailingSlash === "always" ? "/" : "";
      const [url] = urls;
      for (const path of [
        `${prefix}blobs/${"a".repeat(64)}${slash}`,
        `${url}/x${slash}`,
        `/other${url}${slash}`,
      ])
        expect((await send(path)).status, path).toBe(404);
      // A leading `//` must not become a redirect to another host.
      expect((await send(`//example.org${url}`)).headers.get("location")).toBeNull();
    },
    15_000,
  );

  test("a replacement build removes payloads that are no longer compiler-referenced", async () => {
    const root = await createFixture();
    await buildFixture(root);
    roots.push(root);
    expect(await pathExists(join(root, "dist/blobs"))).toBe(true);

    await writeFile(join(root, "content/guides/intro.md"), "# Guide\n\nNo Assets.\n");
    await writeFile(join(root, "content/wiki/intro.md"), "# Wiki\n\nNo Assets.\n");
    await buildFixture(root);

    expect(await pathExists(join(root, "dist/blobs"))).toBe(false);
  }, 15_000);

  test("a failed replacement build leaves no prior or unsafe delivery snapshot", async () => {
    const root = await createFixture();
    await buildFixture(root);
    roots.push(root);
    expect(await pathExists(join(root, "dist/blobs"))).toBe(true);
    await writeFile(join(root, "content/guides/active.svg"), '<svg onload="alert(1)" />');
    await writeFile(join(root, "content/guides/intro.md"), "# Guide\n\n![Active](active.svg)\n");

    await expect(buildFixture(root)).rejects.toBeDefined();

    expect(await pathExists(join(root, "dist/blobs"))).toBe(false);
    expect(await pathExists(join(root, "dist/active.svg"))).toBe(false);
  }, 15_000);

  test("a real server build delivers the compiler snapshot through GET and HEAD", async () => {
    const root = await createFixture({ server: true });
    await buildFixture(root);

    const serverModule = (await import(
      `${pathToFileURL(join(root, "dist/server/entry.mjs")).href}?test=${Date.now()}`
    )) as { fetch: (request: Request) => Promise<Response> };
    const page = await serverModule.fetch(new Request("http://example.test/"));
    roots.push(root);
    expect(await readdir(join(root, "dist/client/blobs"))).toHaveLength(2);
    expect(page.status).toBe(200);
    const html = await page.text();
    const urls = [...html.matchAll(/href="(\/blobs\/[0-9a-f]{64})"/gu)].map((match) => match[1]);
    expect(urls).toHaveLength(4);

    for (const url of new Set(urls)) {
      const get = await serverModule.fetch(new Request(`http://example.test${url}`));
      const bytes = Buffer.from(await get.arrayBuffer());
      const expectedMediaType = bytes.equals(PNG_BYTES) ? "image/png" : "application/pdf";
      expect(bytes.equals(PNG_BYTES) || bytes.equals(PDF_BYTES)).toBe(true);
      expect(get.status).toBe(200);
      expect(get.headers.get("content-type")).toBe(expectedMediaType);
      expect(get.headers.get("content-length")).toBe(String(bytes.byteLength));
      expect(get.headers.get("x-content-type-options")).toBe("nosniff");
      expect(get.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(get.headers.get("content-disposition")).toBeNull();

      const head = await serverModule.fetch(
        new Request(`http://example.test${url}`, { method: "HEAD" }),
      );
      expect(head.status).toBe(200);
      expect(head.headers.get("content-type")).toBe(expectedMediaType);
      expect(head.headers.get("content-length")).toBe(String(bytes.byteLength));
      expect((await head.arrayBuffer()).byteLength).toBe(0);
    }

    for (const url of new Set(urls)) {
      const ranged = await serverModule.fetch(
        new Request(`http://example.test${url}`, { headers: { range: "bytes=0-3" } }),
      );
      expect(ranged.status).toBe(206);
      expect(ranged.headers.get("accept-ranges")).toBe("bytes");
      expect(ranged.headers.get("content-length")).toBe("4");
      expect(ranged.headers.get("content-range")).toMatch(/^bytes 0-3\/\d+$/u);
      expect((await ranged.arrayBuffer()).byteLength).toBe(4);
      const beyond = await serverModule.fetch(
        new Request(`http://example.test${url}`, { headers: { range: "bytes=999999-" } }),
      );
      expect(beyond.status).toBe(416);
    }

    const canonicalUrl = urls[0];
    const digest = canonicalUrl.slice("/blobs/".length);
    for (const method of ["GET", "HEAD"] as const) {
      const query = await serverModule.fetch(
        new Request(`http://example.test${canonicalUrl}?cache=off`, { method }),
      );
      expect(query.status).toBe(200);
      if (method === "HEAD") expect((await query.arrayBuffer()).byteLength).toBe(0);

      for (const rawPath of [
        `/blobs/%${digest.charCodeAt(0).toString(16)}${digest.slice(1)}`,
        `/blobs/%5c${digest}`,
        `/assets/sha256/${digest}`,
      ]) {
        const rejected = await serverModule.fetch(
          new Request(`http://example.test${rawPath}`, { method }),
        );
        expect(rejected.status).toBe(404);
      }
    }

    // The Fetch Request boundary has already erased these raw spellings. A server adapter
    // must reject them before constructing the Request passed to generated middleware.
    for (const rawPath of [
      `/blobs/../blobs/${digest}`,
      `/blobs/%2e%2e/blobs/${digest}`,
      `/blobs/..\\blobs/${digest}`,
    ]) {
      expect(new URL(new Request(`http://example.test${rawPath}`).url).pathname).toBe(canonicalUrl);
    }

    await writeFile(
      join(root, "content/guides/hero.png"),
      Buffer.concat([PNG_BYTES, Buffer.from([0])]),
    );
    const immutable = await serverModule.fetch(new Request(`http://example.test${canonicalUrl}`));
    expect(Buffer.from(await immutable.arrayBuffer())).toEqual(PNG_BYTES);

    for (const rawPath of [
      "/hero.png",
      "/manual.pdf",
      "/unreferenced.png",
      "/spoofed.png",
      "/active.svg",
      "/pointer.png",
      "/filtered.png",
      "/executable.png",
      "/special.png",
      "/images/linked.png",
    ]) {
      const response = await serverModule.fetch(new Request(`http://example.test${rawPath}`));
      expect(response.status).toBe(404);
    }
  }, 15_000);

  test("a real server build delivers opaque download payloads as attachments", async () => {
    const root = await createFixture({ opaqueDownload: true, server: true });
    roots.push(root);
    await buildFixture(root);

    const serverModule = (await import(
      `${pathToFileURL(join(root, "dist/server/entry.mjs")).href}?test=${Date.now()}`
    )) as { fetch: (request: Request) => Promise<Response> };
    const html = await (await serverModule.fetch(new Request("http://example.test/"))).text();
    const urls = new Set([...html.matchAll(/href="(\/blobs\/[0-9a-f]{64})"/gu)].map((m) => m[1]));
    expect(urls.size).toBe(3);

    let opaque = 0;
    for (const url of urls) {
      for (const method of ["GET", "HEAD"] as const) {
        const response = await serverModule.fetch(
          new Request(`http://example.test${url}`, { method }),
        );
        const contentType = response.headers.get("content-type");
        expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
        expect(response.headers.get("content-disposition")).toBe(
          contentType === "application/octet-stream" ? "attachment" : null,
        );
        if (contentType === "application/octet-stream" && method === "GET") {
          expect(Buffer.from(await response.arrayBuffer())).toEqual(OPAQUE_BYTES);
          opaque += 1;
        }
      }
    }
    expect(opaque).toBe(1);
  }, 15_000);
});

/** The page slugs that the fixture's navigation page rendered. */
function navigationSlugs(html: string): string[] {
  return [...html.matchAll(/<li>([^<]*)<\/li>/gu)].map((match) => match[1]);
}

async function fetchNavigation(root: string): Promise<Response> {
  const server = (await import(
    `${pathToFileURL(join(root, "dist/server/entry.mjs")).href}?navigation`
  )) as { fetch: (request: Request) => Promise<Response> };
  return server.fetch(new Request("http://example.test/navigation/"));
}

async function createFixture(
  options: {
    opaqueDownload?: boolean;
    server?: boolean;
    base?: string;
    trailingSlash?: "always" | "never" | "ignore";
    /** The loader name of a second wiki. */
    secondWiki?: string;
    /** Register the second wiki in an integration of its own, next to one from another package copy. */
    separate?: boolean;
  } = {},
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "topik-astro-production-"));
  await symlink(WORKSPACE_NODE_MODULES, join(root, "node_modules"), "dir");
  await mkdir(join(root, "src/pages"), { recursive: true });
  await mkdir(join(root, "content/guides"), { recursive: true });
  await mkdir(join(root, "content/wiki"), { recursive: true });
  await writeFile(join(root, "content/guides/collection.yaml"), "id: guides\ntitle: Guides\n");
  await writeFile(join(root, "content/guides/hero.png"), PNG_BYTES);
  await writeFile(join(root, "content/guides/manual.pdf"), PDF_BYTES);
  await writeFile(join(root, "content/guides/unreferenced.png"), PNG_BYTES);
  await writeFile(join(root, "content/guides/spoofed.png"), "not image bytes");
  await writeFile(join(root, "content/guides/active.svg"), '<svg onload="alert(1)" />');
  await writeFile(
    join(root, "content/guides/pointer.png"),
    `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 1\n`,
  );
  await writeFile(join(root, "content/guides/.gitattributes"), "filtered.png filter=custom\n");
  await writeFile(join(root, "content/guides/filtered.png"), PNG_BYTES);
  await writeFile(join(root, "content/guides/executable.png"), PNG_BYTES);
  await chmod(join(root, "content/guides/executable.png"), 0o755);
  await execFileAsync("mkfifo", [join(root, "content/guides/special.png")]);
  await mkdir(join(root, "content/guides/shared"));
  await writeFile(join(root, "content/guides/shared/linked.png"), PNG_BYTES);
  await symlink("shared", join(root, "content/guides/images"), "dir");
  await writeFile(
    join(root, "content/guides/intro.md"),
    `# Guide\n\n![Guide image](hero.png)\n\n[Guide manual](manual.pdf)\n${options.opaqueDownload === true ? "\n[Guide notes](notes.txt)\n" : ""}`,
  );
  if (options.opaqueDownload === true) {
    await writeFile(join(root, "content/guides/notes.txt"), OPAQUE_BYTES);
  }
  await writeFile(
    join(root, "content/wiki/wiki.yaml"),
    "id: docs\ntitle: Docs\nnavigation:\n  - intro\n",
  );
  await writeFile(join(root, "content/wiki/hero.png"), PNG_BYTES);
  await writeFile(join(root, "content/wiki/manual.pdf"), PDF_BYTES);
  await writeFile(
    join(root, "content/wiki/intro.md"),
    "# Wiki\n\n![Wiki image](hero.png)\n\n[Wiki manual](manual.pdf)\n",
  );
  await writeFile(
    join(root, "topik-loaders.mjs"),
    `import { createProjectAssetNameGenerator } from "@topik/core";\nimport { topikGuidesLoader, topikWikiLoader } from ${JSON.stringify(TOPIK_ASTRO_SOURCE)};\nexport const guidesLoader = topikGuidesLoader({ dir: new URL("./content/guides", import.meta.url).pathname, name: "production-guides", assets: { generateName: createProjectAssetNameGenerator({ projectRoot: new URL("./content", import.meta.url).pathname, projectNamespace: "astro-project" }) } });\nexport const wikiLoader = topikWikiLoader({ dir: new URL("./content/wiki", import.meta.url).pathname, name: "production-wiki", assets: { generateName: createProjectAssetNameGenerator({ projectRoot: new URL("./content", import.meta.url).pathname, projectNamespace: "astro-project" }) } });\n`,
  );
  if (options.secondWiki !== undefined) {
    await mkdir(join(root, "content/second"));
    await writeFile(
      join(root, "content/second/wiki.yaml"),
      "id: second\ntitle: Second\nnavigation:\n  - second\n",
    );
    await writeFile(join(root, "content/second/second.md"), "# Second\n");
    await appendFile(
      join(root, "topik-loaders.mjs"),
      `export const secondLoader = topikWikiLoader({ dir: new URL("./content/second", import.meta.url).pathname, name: ${JSON.stringify(options.secondWiki)} });\n`,
    );
  }
  if (options.separate === true) {
    // A second copy of the package has a loader registry of its own.
    await cp(import.meta.dirname, join(root, "package-copy"), {
      recursive: true,
      filter: (path) => !path.includes("__fixtures__") && !path.endsWith(".test.ts"),
    });
    await mkdir(join(root, "content/copied"));
    await writeFile(
      join(root, "content/copied/wiki.yaml"),
      "id: copied\ntitle: Copied\nnavigation:\n  - copied\n",
    );
    await writeFile(join(root, "content/copied/copied.md"), "# Copied\n");
    await appendFile(
      join(root, "topik-loaders.mjs"),
      `import { topikWikiLoader as copyWikiLoader } from "./package-copy/index.ts";\nexport const copyLoader = copyWikiLoader({ dir: new URL("./content/copied", import.meta.url).pathname, name: "copy" });\n`,
    );
  }
  const wikiLoaders = [
    "wikiLoader",
    ...(options.secondWiki === undefined ? [] : ["secondLoader"]),
    ...(options.separate === true ? ["copyLoader"] : []),
  ].join(", ");
  await writeFile(
    join(root, "src/pages/navigation.astro"),
    `---\nimport { ${wikiLoaders} } from "../../topik-loaders.mjs";\nconst nodes = (await Promise.all([${wikiLoaders}].map((loader) => loader.getNavigation()))).flat();\n---\n<ul>{nodes.map((node) => <li>{node.slug}</li>)}</ul>\n`,
  );
  if (options.server !== true) {
    await mkdir(join(root, "src/pages/pages"));
    await writeFile(
      join(root, "src/pages/pages/[slug].astro"),
      `---\nimport { wikiLoader } from "../../../topik-loaders.mjs";\nexport async function getStaticPaths() { return (await wikiLoader.getNavigation()).map((node) => ({ params: { slug: node.slug } })); }\n---\n<p>{Astro.params.slug}</p>\n`,
    );
  }
  await writeFile(
    join(root, "src/content.config.mjs"),
    `import { defineCollection } from "astro:content";\nimport { guidesLoader, wikiLoader } from "../topik-loaders.mjs";\nexport const collections = { guides: defineCollection({ loader: guidesLoader }), wiki: defineCollection({ loader: wikiLoader }) };\n`,
  );
  // Astro keeps the content store in its cache, by default in the shared `node_modules`.
  // An integration after Topik has the last word on `trailingSlash`.
  await writeFile(
    join(root, "astro.config.mjs"),
    `import { defineConfig } from "astro/config";\nimport { topik } from ${JSON.stringify(TOPIK_ASTRO_SOURCE)};\nimport { guidesLoader, ${wikiLoaders} } from "./topik-loaders.mjs";\n${options.separate === true ? 'import { topik as topikCopy } from "./package-copy/index.ts";\n' : ""}${options.server === true ? 'import testAdapter from "./test-adapter.mjs";\n' : ""}export default defineConfig({ cacheDir: "./.cache", base: ${JSON.stringify(options.base ?? "/")}, trailingSlash: ${JSON.stringify(options.trailingSlash === "always" ? "never" : "always")}, ${options.server === true ? 'output: "server", adapter: testAdapter(), ' : ""}integrations: [topik({ loaders: [guidesLoader, ${options.separate === true ? "] }), topikCopy({ loaders: [copyLoader] }), topik({ loaders: [wikiLoader] }), topik({ loaders: [wikiLoader, secondLoader" : wikiLoaders}] }), { name: "late", hooks: { "astro:config:setup": ({ updateConfig }) => { updateConfig({ trailingSlash: ${JSON.stringify(options.trailingSlash ?? "ignore")} }); } } }] });\n`,
  );
  if (options.server === true) {
    await writeFile(
      join(root, "test-adapter.mjs"),
      `export default function testAdapter() { return { name: "topik-test-adapter", hooks: { "astro:config:done": ({ setAdapter }) => setAdapter({ name: "topik-test-adapter", serverEntrypoint: new URL("./test-server-entry.mjs", import.meta.url), exports: ["fetch"], supportedAstroFeatures: { staticOutput: "stable", hybridOutput: "stable", serverOutput: "stable", i18nDomains: "stable", envGetSecret: "stable", sharpImageService: "stable" } }) } }; }\n`,
    );
    await writeFile(
      join(root, "test-server-entry.mjs"),
      `import { App } from "astro/app";\nexport function createExports(manifest) { const app = new App(manifest); return { fetch(request) { return app.render(request); } }; }\n`,
    );
  }
  await writeFile(
    join(root, "src/pages/index.astro"),
    `---\nimport { getCollection } from "astro:content";\nimport { guidesLoader, wikiLoader } from "../../topik-loaders.mjs";\nconst entries = [...await getCollection("guides"), ...await getCollection("wiki")];\nconst urls = entries.flatMap((entry) => [...entry.body.matchAll(/asset:(auto-v1-[a-z2-7]{51}[aq])/g)].map((match) => (entry.collection === "guides" ? guidesLoader : wikiLoader).resolveAsset(match[1])));\n---\n{entries.map((entry) => <pre>{entry.body}</pre>)}\n{urls.map((url) => <a href={url}>{url}</a>)}\n`,
  );
  return root;
}

/** Builds the site and returns its log. */
async function buildFixture(root: string): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync(ASTRO_CLI, ["build", "--force"], {
      cwd: root,
      env: { ...process.env, NO_COLOR: "1" },
    });
    return `${stdout}\n${stderr}`;
  } catch (error) {
    const output = error as Error & { stderr?: string; stdout?: string };
    throw new Error(
      `${output.message}\nroot=${root}\n${output.stdout ?? ""}\n${output.stderr ?? ""}`,
    );
  }
}

async function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
