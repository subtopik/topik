import { describe, expect, expectTypeOf, test, vi } from "vite-plus/test";
import type { Guide } from "@topik/schema/guide/v1";
import type { Wiki } from "@topik/schema/wiki/v1";
import type { WikiPage } from "@topik/schema/wiki-page/v1";
import type { Resource as RootResource } from "./index";
import {
  pairPreview,
  parsePreviewConnectFragment,
  PreviewPairingError,
  previewServerOrigin,
  type PreviewState,
  type Resource,
} from "./preview";
import type { Watcher } from "./watch";

test("PreviewState defaults to the schema-generated resource union", () => {
  expectTypeOf<PreviewState>().toEqualTypeOf<PreviewState<Resource>>();
  expectTypeOf<PreviewState["resources"]>().toEqualTypeOf<Resource[]>();
  expectTypeOf<Watcher["state"]>().toEqualTypeOf<PreviewState>();
});

test("the preview entry point names the same resource union as the package root", () => {
  expectTypeOf<Resource>().toEqualTypeOf<RootResource>();
  expectTypeOf<Wiki>().toExtend<Resource>();
  expectTypeOf<WikiPage>().toExtend<Resource>();
});

test("PreviewState accepts a consumer's own resource type", () => {
  type ValidatedResource = Wiki | WikiPage;
  type ValidatedState = PreviewState<ValidatedResource>;

  expectTypeOf<ValidatedState["resources"]>().toEqualTypeOf<ValidatedResource[]>();
  expectTypeOf<Omit<ValidatedState, "resources">>().toEqualTypeOf<
    Omit<PreviewState, "resources">
  >();
  expectTypeOf<ValidatedState>().toExtend<PreviewState>();
  // A narrowed state rejects resources outside its union.
  expectTypeOf<Guide[]>().not.toExtend<ValidatedState["resources"]>();
});

describe("parsePreviewConnectFragment", () => {
  test("reads the port and code the editor link carries", () => {
    expect(parsePreviewConnectFragment("#port=50001&code=12345678")).toEqual({
      port: 50001,
      code: "12345678",
    });
    expect(parsePreviewConnectFragment("port=50001&code=1234-5678&later=1")).toEqual({
      port: 50001,
      code: "12345678",
    });
    expect(parsePreviewConnectFragment("#port=50001")).toEqual({ port: 50001 });
    expect(parsePreviewConnectFragment("#port=50001&code=123")).toEqual({ port: 50001 });
  });

  test("refuses a missing or invalid port", () => {
    for (const hash of [
      "",
      "#code=12345678",
      "#port=0",
      "#port=65536",
      "#port=50001x",
      "#port=-1",
    ]) {
      expect(parsePreviewConnectFragment(hash)).toBeUndefined();
    }
  });
});

describe("previewServerOrigin", () => {
  test.each([
    [50001, "http://127.0.0.1:50001"],
    [81, "http://127.0.0.1:81"],
    // URL parsers and browsers leave the default port out of an origin.
    [80, "http://127.0.0.1"],
  ])("returns the normalized origin for port %i", (port, expected) => {
    const origin = previewServerOrigin(port);
    expect(origin).toBe(expected);
    expect(new URL(origin).origin).toBe(origin);
  });
});

describe("pairPreview", () => {
  const origin = previewServerOrigin(50001);
  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers }));

  test("posts the code and returns the session token", async () => {
    const fetch = reply(200, { token: "a".repeat(43) });
    await expect(pairPreview({ origin, code: "12345678", fetch })).resolves.toBe("a".repeat(43));
    expect(fetch).toHaveBeenCalledWith(
      "http://127.0.0.1:50001/pair",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ code: "12345678" }) }),
    );
  });

  test.each([
    [reply(403, { error: "pairing-code-invalid" }), "code-invalid", undefined],
    [reply(429, { error: "pairing-locked" }, { "Retry-After": "4" }), "locked", 4],
    // A browser cannot read Retry-After unless the server exposes it.
    [reply(429, { error: "pairing-locked" }), "locked", undefined],
    [reply(200, { token: "not valid!" }), "unexpected", undefined],
    [reply(500, {}), "unexpected", undefined],
    [
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
      "unreachable",
      undefined,
    ],
  ] as const)("reports a failure as a reason", async (fetch, reason, retryAfterSeconds) => {
    const failure = await pairPreview({ origin, code: "12345678", fetch }).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(PreviewPairingError);
    expect(failure).toMatchObject({ reason, retryAfterSeconds });
  });
});
