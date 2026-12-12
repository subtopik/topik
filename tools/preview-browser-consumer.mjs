import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { once } from "node:events";
import { TOPIK_PREVIEW_PROTOCOL } from "@topik/core/preview";

// Run from an installed public cohort. Browser tooling is supplied by the test runner.
const { createServer } = await import(pathToFileURL(process.argv[2]).href);
const playwrightModule = await import(pathToFileURL(process.argv[3]).href);
const { chromium } = playwrightModule.default ?? playwrightModule;
const root = import.meta.dirname;
const dir = await mkdtemp(join(tmpdir(), "topik-preview-consumer-"));
const png = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000000500010d0a2db40000000049454e44ae426082",
  "hex",
);
const downloadBytes = Buffer.from("download bytes\n");
// A two-second 16x16 VP8 WebM: Chromium builds without proprietary codecs play it.
const webm = Buffer.from(
  [
    "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAMCEU2bdLpNu4tTq4QVSalmU6yBoU",
    "27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggEeTbuMU6uEHFO7a1OsggLa7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAA",
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "AAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYuMTAwV0GNTGF2ZjYwLjE2LjEwMESJiECfQAAAAAAAFlSua8Gu",
    "AQAAAAAAADjXgQFzxYjzzi9FKnUgBJyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAvrwgDgibCBELqBEJqBAhJUw2",
    "f8c3OgY8CAZ8iaRaOHRU5DT0RFUkSHjUxhdmY2MC4xNi4xMDBzc9ZjwItjxYjzzi9FKnUgBGfIoUWjh0VOQ09ERVJE",
    "h5RMYXZjNjAuMzEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDIuMDAwMDAwMDAwAB9DtnVBNeeBAK",
    "O7gQAAgLACAJ0BKhAAEAAARwiFhYiFhIgCAgJ1qgP4Agz9+wD++2iX/z0zXmD/Jz/9uR/tyP9uR/+2wgCjlYEAyACx",
    "AQABEBAAGAAYWC/0AAgAAKOVgQGQALEBAAEQEAAYABhYL/QACAAAo5WBAlgAsQEAARAQABgAGFgv9AAIAACjlYEDIA",
    "CxAQABEBAAGAAYWC/0AAgAAKO7gQPogLACAJ0BKhAAEAAARwiFhYiFhIgCAgJ1qgP4Agz9+wD++2iX/z0zXmD/Jz/9",
    "uR/tyP9uR/+2wgCjlYEEsACxAQABEBAAGAAYWC/0AAgAAKOVgQV4ALEBAAEQEAAYABhYL/QACAAAo5WBBkAAsQEAAR",
    "AQABgAGFgv9AAIAACjlYEHCACxAQABEBAAGAAYWC/0AAgAABxTu2uju4+zgQC3iveBAfGCAZ/wgQO7kLOCA+i3iveB",
    "AfGCAZ/wgZw=",
  ].join(""),
  "base64",
);
const configuration = (pages = ["z", "a"]) =>
  JSON.stringify({
    id: "course",
    title: "Course",
    slug: "course",
    modules: [{ id: "module", title: "Module", slug: "module", pages }],
  });
await writeFile(
  join(dir, ".topik.yaml"),
  JSON.stringify({
    version: 1,
    namespace: "preview-consumer",
    sources: [{ kind: "course", config: "course.yaml" }],
  }),
);
await writeFile(join(dir, "course.yaml"), configuration());
await writeFile(join(dir, "hero.png"), png);
await writeFile(join(dir, "dark.png"), png);
await writeFile(join(dir, "download.txt"), downloadBytes);
await writeFile(join(dir, "clip.webm"), webm);
await writeFile(
  join(dir, "z.md"),
  '---\nid: z-page\ntitle: Z\nslug: z\n---\n# Z\n\n![Hero](hero.png)\n\n{% figure src="hero.png" darkSrc="dark.png" alt="Figure" /%}\n\n{% video src="clip.webm" title="Clip" /%}\n\n[Download](download.txt)\n',
);
await writeFile(join(dir, "a.md"), "---\nid: a-page\ntitle: A\nslug: a\n---\n# A\n");
const host = await createServer({
  root,
  configFile: false,
  server: { host: "127.0.0.1", port: 0 },
  logLevel: "error",
});
await host.listen();
const allowedOrigin = `http://127.0.0.1:${host.httpServer.address().port}`;
const cli = spawn(
  process.execPath,
  [
    join(root, "node_modules/@topik/cli/dist/cli.mjs"),
    "dev",
    dir,
    "--port",
    "0",
    "--allow-origin",
    allowedOrigin,
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);
let output = "";
cli.stderr.on("data", (chunk) => {
  output += chunk;
});
const { origin, code } = await new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error(`CLI did not start: ${output}`)), 15000);
  cli.stdout.on("data", (chunk) => {
    output += chunk;
    // The banner may be styled when the environment forces color, so match its plain text.
    const plain = stripVTControlCharacters(output);
    const match = /Preview server:\s+http:\/\/127\.0\.0\.1:(\d+)/u.exec(plain);
    const pairingCode = /Pairing code:\s+(\d{4})-(\d{4})/u.exec(plain);
    if (match && pairingCode) {
      clearTimeout(timeout);
      resolve({ origin: `http://127.0.0.1:${match[1]}`, code: pairingCode[1] + pairingCode[2] });
    }
  });
  cli.once("exit", () => {
    clearTimeout(timeout);
    reject(new Error(`CLI exited: ${output}`));
  });
});
let browser;
try {
  assert.equal(TOPIK_PREVIEW_PROTOCOL, "topik-preview/3");
  assert.deepEqual((await (await fetch(`${origin}/health`)).json()).capabilities, [
    TOPIK_PREVIEW_PROTOCOL,
  ]);
  // Project content needs a paired session. The page pairs with the code from the terminal
  // output, so a real browser makes the cross-origin POST /pair and its preflight.
  assert.equal((await fetch(`${origin}/resources`)).status, 401);
  await writeFile(
    join(root, "preview.html"),
    '<div id="root"></div><script type="module" src="/preview-app.jsx"></script>',
  );
  await writeFile(
    join(root, "preview-app.jsx"),
    `
import React from "react";
import { createRoot } from "react-dom/client";
import { compileTopikContent, renderTopikContent, createPreviewAssetAdapter } from "@topik/content-react";
import { defaultTopikComponents } from "@topik/content-react/theme";
import { pairPreview } from "@topik/core/preview";
const origin = ${JSON.stringify(origin)};
window.pairPreview = pairPreview;
const token = await pairPreview({ origin, code: ${JSON.stringify(code)} });
window.token = token;
const root = createRoot(document.getElementById("root"));
window.states = [];
let adapter;
let latest;
window.accept = state => {
  if (latest && latest.sessionId === state.sessionId && state.sequence <= latest.sequence) return;
  latest = state; window.latest = state; window.states.push(state);
  if (state.status !== "ready") return;
  adapter?.dispose();
  adapter = createPreviewAssetAdapter({ origin, token, snapshot: state });
  const page = state.resources.find(r => r.type === "CoursePage" && r.name === "z-page");
  root.render(page ? renderTopikContent(compileTopikContent(page.spec.content.value), { previewAssets: adapter, components: defaultTopikComponents }) : React.createElement("p", {}, "No pages"));
};
window.dispose = () => { root.unmount(); adapter?.dispose(); window.stream.close(); };
window.stream = new EventSource(origin + "/events?token=" + token);
window.stream.addEventListener("preview-state", event => window.accept(JSON.parse(event.data)));
`,
  );
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  });
  const page = await browser.newPage();
  const requests = [];
  page.on("request", (request) => {
    if (request.url().startsWith(`${origin}/blobs/`)) requests.push(request);
  });
  await page.goto(`${allowedOrigin}/preview.html`);
  await page.waitForFunction(
    () =>
      document.querySelectorAll("img").length === 2 &&
      [...document.querySelectorAll("img")].every((img) => img.naturalWidth === 1),
  );
  const token = await page.evaluate(() => window.token);
  const authorization = { Authorization: `Bearer ${token}` };
  assert.equal(
    (await (await fetch(`${origin}/health`, { headers: authorization })).json()).authenticated,
    true,
  );
  // Video streams from the producer in ranges, with CORS from the allowed origin, and loads
  // nothing until it is played.
  await page.waitForSelector("video");
  assert.equal(await page.locator("video").getAttribute("crossorigin"), "anonymous");
  assert.equal(await page.locator("video").getAttribute("preload"), "none");
  assert.equal(requests.filter((request) => request.resourceType() === "media").length, 0);
  // The stream plays and seeks.
  await page.locator("video").evaluate((video) => {
    video.muted = true;
    return video.play();
  });
  await page.waitForFunction(() => document.querySelector("video").currentTime > 0);
  assert.ok(Math.abs((await page.locator("video").evaluate((video) => video.duration)) - 2) < 0.5);
  await page.locator("video").evaluate(
    (video) =>
      new Promise((resolve) => {
        video.addEventListener("seeked", resolve, { once: true });
        video.currentTime = 1.5;
      }),
  );
  assert.ok((await page.locator("video").evaluate((video) => video.currentTime)) >= 1.4);
  const videoRequests = requests.filter((request) => request.resourceType() === "media");
  assert.ok(videoRequests.length >= 1);
  for (const request of videoRequests) {
    assert.match((await request.allHeaders()).range ?? "", /^bytes=\d+-\d*$/u);
    assert.equal((await request.response())?.status(), 206);
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.querySelector("picture img").naturalWidth === 1);
  const promisedDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).click();
  const downloaded = await promisedDownload;
  assert.deepEqual(await readFile(await downloaded.path()), downloadBytes);
  assert.equal(await page.locator("a[href^='blob:'], a[href^='http://127.0.0.1']").count(), 0);
  assert.ok(requests.length >= 2);
  for (const request of requests) {
    const headers = await request.allHeaders();
    assert.equal(headers.origin, allowedOrigin);
    // Video cannot send headers, so its URL carries the token; fetched media sends the header.
    if (request.resourceType() === "media") {
      assert.equal(new URL(request.url()).searchParams.get("token"), token);
    } else {
      assert.equal(headers.authorization, `Bearer ${token}`);
      assert.equal(new URL(request.url()).searchParams.has("token"), false);
    }
    const url = new URL(request.url());
    assert.ok(url.searchParams.get("sessionId"));
    assert.equal(url.searchParams.get("generation"), "1");
  }
  const first = await page.evaluate(() => window.latest);
  await writeFile(join(dir, "course.yaml"), configuration(["a", "z"]));
  await page.waitForFunction(
    (generation) => window.latest.status === "ready" && window.latest.generation > generation,
    first.generation,
  );
  const reordered = await page.evaluate(() => window.latest);
  // Order lives in the module's page list, so a reorder changes that list only.
  const pages = (state) =>
    state.resources.find((resource) => resource.type === "CourseModule").spec.pages;
  assert.equal(pages(reordered)[0], "a-page");
  assert.deepEqual(
    reordered.resources.filter((resource) => resource.type === "CoursePage"),
    first.resources.filter((resource) => resource.type === "CoursePage"),
  );
  // Delayed HTTP snapshots cannot roll this example consumer back after an SSE commit.
  await page.evaluate((state) => window.accept(state), first);
  assert.equal(await page.evaluate(() => window.latest.sequence), reordered.sequence);
  await writeFile(join(dir, "course.yaml"), "title: [invalid");
  await page.waitForFunction(() => window.latest.status === "error");
  const failed = await page.evaluate(() => window.latest);
  assert.equal(failed.generation, reordered.generation);
  assert.deepEqual(failed.resources, reordered.resources);
  await page.evaluate(() => window.stream.close());
  await page.evaluate(
    ({ origin, token }) => {
      window.stream = new EventSource(`${origin}/events?token=${token}`);
      window.stream.addEventListener("preview-state", (event) => {
        window.reconnected = JSON.parse(event.data);
      });
    },
    { origin, token },
  );
  await page.waitForFunction(() => window.reconnected?.status === "error");
  assert.deepEqual(await page.evaluate(() => window.reconnected), failed);
  await page.evaluate(() =>
    window.stream.addEventListener("preview-state", (event) =>
      window.accept(JSON.parse(event.data)),
    ),
  );
  await writeFile(join(dir, "course.yaml"), configuration(["a", "z"]));
  await page.waitForFunction(
    (generation) => window.latest.status === "ready" && window.latest.generation > generation,
    failed.generation,
  );
  // Signature-only PNGs pass media sniffing but must surface browser decode failure.
  const beforeDecodeFailure = await page.evaluate(() => window.latest.generation);
  await writeFile(join(dir, "hero.png"), png.subarray(0, 8));
  await writeFile(join(dir, "dark.png"), png.subarray(0, 8));
  await page.waitForFunction(
    (generation) => window.latest.status === "ready" && window.latest.generation > generation,
    beforeDecodeFailure,
  );
  await page.waitForFunction(() => document.querySelectorAll('[role="alert"]').length === 2);
  assert.equal(await page.getByRole("heading", { name: "Z", exact: true }).count(), 1);
  assert.equal(await page.locator("img").count(), 0);
  const beforeDecodeRecovery = await page.evaluate(() => window.latest.generation);
  await writeFile(join(dir, "hero.png"), png);
  await writeFile(join(dir, "dark.png"), png);
  await page.waitForFunction(
    (generation) =>
      window.latest.status === "ready" &&
      window.latest.generation > generation &&
      document.querySelectorAll("img").length === 2 &&
      [...document.querySelectorAll("img")].every((img) => img.naturalWidth === 1),
    beforeDecodeRecovery,
  );
  assert.equal(await page.getByRole("alert").count(), 0);
  await writeFile(join(dir, "course.yaml"), configuration([]));
  await page.getByText("No pages", { exact: true }).waitFor();
  assert.equal(
    (await page.evaluate(() => window.latest.resources)).filter((r) => r.type === "CoursePage")
      .length,
    0,
  );
  const payloadPath = first.payloads[0].path;
  assert.equal(
    (
      await fetch(`${origin}/${payloadPath}?sessionId=other&generation=1`, {
        headers: authorization,
      })
    ).status,
    409,
  );
  assert.equal(
    (await fetch(`${origin}/${payloadPath}`, { headers: { Origin: "https://evil.test" } })).status,
    403,
  );
  // A browser reads the lockout and its Retry-After, which the server exposes to CORS.
  const locked = await page.evaluate(async (origin) => {
    const wrong = () => window.pairPreview({ origin, code: "00000000" }).catch((error) => error);
    for (let attempt = 0; attempt < 5; attempt++) await wrong();
    const error = await wrong();
    return { reason: error.reason, retryAfterSeconds: error.retryAfterSeconds };
  }, origin);
  assert.equal(locked.reason, "locked");
  assert.ok(locked.retryAfterSeconds >= 1);
  await page.evaluate(() => window.dispose());
  console.log(
    "Verified packed CLI preview feed and browser image, light/dark figure, streamed video, download and recovery integration",
  );
} finally {
  await browser?.close();
  cli.kill("SIGINT");
  await once(cli, "exit");
  await host.close();
  await rm(dir, { recursive: true, force: true });
  await rm(join(root, "preview.html"), { force: true });
  await rm(join(root, "preview-app.jsx"), { force: true });
}
