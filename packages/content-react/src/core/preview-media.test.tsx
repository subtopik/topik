// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
import {
  Activity,
  act,
  startTransition,
  Suspense,
  useEffect,
  useLayoutEffect,
  StrictMode,
} from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { TopikContent } from "../theme/TopikContent";
import { defaultTopikComponents } from "../theme/components";
import { compileTopikContent, renderTrustedTopikTree } from "./render";
import {
  createPreviewAssetAdapter,
  previewAssetToken,
  type PreviewAssetAdapter,
} from "./preview-assets";
import { PreviewMedia } from "./preview-media";
const name = `auto-v1-${"a".repeat(52)}`;
const otherName = `auto-v1-${"b".repeat(51)}a`;
const bytes = new Uint8Array([1, 2, 3]);
const digest = createHash("sha256").update(bytes).digest("hex");
let root: Root;
let adapter: PreviewAssetAdapter;
let container: HTMLDivElement;
function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL() {
        return "blob:managed";
      }
      static revokeObjectURL() {}
    },
  );
  adapter = createPreviewAssetAdapter({
    origin: "http://localhost:50001",
    token: "preview-token",
    snapshot: {
      sessionId: "one",
      generation: 1,
      resources: [name, otherName].map((assetName) => ({
        type: "Asset",
        name: assetName,
        spec: {
          uri: `blobs/${digest}`,
          integrity: `sha256:${digest}`,
          size: 3,
          mediaType: "image/png",
        },
      })),
      payloads: [
        {
          path: `blobs/${digest}`,
          integrity: `sha256:${digest}`,
          size: 3,
          mediaType: "image/png",
          assetNames: [name, otherName],
        },
      ],
    },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
}
afterEach(async () => {
  await act(async () => root?.unmount());
  adapter?.dispose();
  container?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("failed media has an accessible explanation while text remains readable", async () => {
  setup();
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("private network error")));
  await act(async () =>
    root.render(
      <TopikContent content={`Text survives.\n\n![Hero](asset:${name})`} previewAssets={adapter} />,
    ),
  );
  expect(container.textContent).toContain("Text survives.");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Preview media unavailable.",
  );
  expect(container.textContent).not.toContain("private network error");
});

test.each(["success", "failure"] as const)(
  "retains an image load that settles while Suspense hides its content: %s",
  async (outcome) => {
    setup();
    let finish!: (value: Response) => void;
    let fail!: (reason: Error) => void;
    let requested!: URL;
    const fetcher = vi.fn((url: URL) => {
      requested = url;
      return new Promise<Response>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
    });
    vi.stubGlobal("fetch", fetcher);
    const objectUrl = vi.spyOn(URL, "createObjectURL");
    const never = new Promise<void>(() => {});
    function Block({ block }: { block: boolean }) {
      if (block) throw never;
      return null;
    }
    // Keep the media's props stable so revealing the boundary does not start a new load.
    const media = <TopikContent content={`![Hero](asset:${name})`} previewAssets={adapter} />;
    function Page({ block = false }) {
      return (
        <Suspense fallback="Waiting">
          {media}
          <Block block={block} />
        </Suspense>
      );
    }
    await act(async () => root.render(<Page />));
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<Page block />));
    expect(container.textContent).toContain("Waiting");
    await act(async () => {
      if (outcome === "success") {
        finish(mediaResponse(requested));
        await vi.waitFor(() => expect(objectUrl).toHaveBeenCalledTimes(1));
      } else {
        fail(new Error("Temporary failure"));
      }
    });
    await act(async () => root.render(<Page />));
    expect(container.textContent).not.toContain("Waiting");
    expect(container.querySelector('[role="status"]')).toBeNull();
    if (outcome === "success") {
      expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:managed");
      expect(container.querySelector('[role="alert"]')).toBeNull();
    } else {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "Preview media unavailable.",
      );
      expect(container.querySelector("img")).toBeNull();
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);

test.each(["unchanged", "suspended", "rerendered", "replaced", "restored", "unmounted"] as const)(
  "a delayed download respects committed content: %s",
  async (lifecycle) => {
    setup();
    let finish!: (value: Response) => void;
    let requested!: URL;
    vi.stubGlobal("fetch", (url: URL) => {
      requested = url;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    });
    const objectUrl = vi.spyOn(URL, "createObjectURL");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const never = new Promise<void>(() => {});
    let suspended = false;
    function Block({ block }: { block: boolean }) {
      if (block) {
        suspended = true;
        throw never;
      }
      return null;
    }
    function Page({ replacement = false, block = false, className = "" }) {
      return (
        <Suspense fallback="Waiting">
          <TopikContent
            className={className}
            content={`[${replacement ? "Changed page" : "Download"}](asset:${name})`}
            previewAssets={adapter}
            // An inline resolver re-resolves the same document on every parent render.
            resolveAsset={() => undefined}
          />
          <Block block={block} />
        </Suspense>
      );
    }
    await act(async () => root.render(<Page />));
    expect(container.querySelector("a")).toBeNull();
    if (lifecycle === "suspended") {
      await act(async () => {
        startTransition(() => root.render(<Page replacement block />));
      });
      expect(suspended).toBe(true);
      expect(container.querySelector("button")?.textContent).toBe("Download");
      expect(container.textContent).not.toContain("Waiting");
    }
    await act(async () => container.querySelector("button")!.click());
    if (lifecycle === "rerendered") {
      await act(async () => root.render(<Page className="updated" />));
      expect(container.querySelector("button")?.textContent).toBe("Download");
    } else if (lifecycle === "replaced") {
      await act(async () => root.render(<Page replacement />));
      expect(container.querySelector("button")?.textContent).toBe("Changed page");
    } else if (lifecycle === "restored") {
      // Content changed in between, even though it now matches the clicked content again.
      await act(async () => root.render(<Page replacement />));
      await act(async () => root.render(<Page />));
      expect(container.querySelector("button")?.textContent).toBe("Download");
    } else if (lifecycle === "unmounted") {
      await act(async () => root.render(null));
      expect(container.querySelector("button")).toBeNull();
    }
    await act(async () => {
      finish(mediaResponse(requested));
      await vi.waitFor(() => expect(objectUrl).toHaveBeenCalledTimes(1));
    });
    expect(click).toHaveBeenCalledTimes(
      lifecycle === "unchanged" || lifecycle === "suspended" || lifecycle === "rerendered" ? 1 : 0,
    );
  },
);

test("a delayed download is cancelled when only its child image Asset changes", async () => {
  setup();
  const finishes: ((value: Response) => void)[] = [];
  const requests: URL[] = [];
  vi.stubGlobal("fetch", (url: URL) => {
    requests.push(url);
    return new Promise<Response>((resolve) => finishes.push(resolve));
  });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const page = (image: string) => (
    <TopikContent content={`[![Hero](asset:${image})](asset:${name})`} previewAssets={adapter} />
  );
  await act(async () => root.render(page(name)));
  await act(async () => container.querySelector("button")!.click());
  const pending = finishes.length;
  await act(async () => root.render(page(otherName)));
  await act(async () => {
    for (const [index, finish] of finishes.entries()) finish(mediaResponse(requests[index]));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(pending).toBeGreaterThan(0);
  expect(click).not.toHaveBeenCalled();
});

function mediaResponse(url: URL) {
  const result = new Response(bytes, { headers: { "content-type": "image/png" } });
  Object.defineProperty(result, "url", { value: url.href });
  return result;
}
async function showMedia(content: string) {
  await act(async () => root.render(<TopikContent content={content} previewAssets={adapter} />));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(container.querySelector("img")).not.toBeNull();
  });
}

test("revisiting failed media retries with the same generation adapter", async () => {
  setup();
  const fetcher = vi
    .fn<(url: URL) => Promise<Response>>()
    .mockRejectedValueOnce(new Error("Temporary failure"))
    .mockImplementation(async (url) => mediaResponse(url));
  vi.stubGlobal("fetch", fetcher);
  const content = `![Hero](asset:${name})`;
  await act(async () => root.render(<TopikContent content={content} previewAssets={adapter} />));
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => root.render(null));
  await showMedia(content);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
  await act(async () => root.render(null));
  await showMedia(content);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each([
  `Text survives.\n\n![Hero](asset:${name})`,
  `Text survives.\n\n{% figure src="asset:${name}" darkSrc="asset:${name}" alt="Figure" /%}`,
])("browser image errors explain failed media without retry loops: %s", async (content) => {
  setup();
  const fetcher = vi.fn(async (url: URL) => mediaResponse(url));
  vi.stubGlobal("fetch", fetcher);
  await showMedia(content);
  await act(async () => container.querySelector("img")!.dispatchEvent(new Event("error")));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Preview media unavailable.",
  );
  expect(container.textContent).toContain("Text survives.");
  expect(container.querySelector("img")).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("late image errors from retired content and disposed generations are ignored", async () => {
  setup();
  vi.stubGlobal("fetch", async (url: URL) => mediaResponse(url));
  await showMedia(`![Old](asset:${name})`);
  const retired = container.querySelector("img")!;
  await showMedia(`![Current](asset:${name})`);
  expect(container.querySelector("img")).not.toBe(retired);
  await act(async () => retired.dispatchEvent(new Event("error")));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  adapter.dispose();
  await act(async () => container.querySelector("img")!.dispatchEvent(new Event("error")));
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test.each([false, true])(
  "suppresses downloads before passive unmount cleanup (StrictMode: %s)",
  async (strict) => {
    setup();
    vi.stubGlobal("fetch", async (url: URL) => mediaResponse(url));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const actualDigest = await crypto.subtle.digest("SHA-256", bytes);
    let finishDigest!: (value: ArrayBuffer) => void;
    const hashing = vi.spyOn(crypto.subtle, "digest").mockImplementation(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          finishDigest = resolve;
        }),
    );
    let passiveCleanup = false;
    let removed!: () => void;
    const afterRemoval = new Promise<void>((resolve) => {
      removed = resolve;
    });
    function Sentinel() {
      useEffect(() => {
        passiveCleanup = false;
        return () => {
          passiveCleanup = true;
        };
      }, []);
      return null;
    }
    function Page({ show }: { show: boolean }) {
      useLayoutEffect(() => {
        if (!show) {
          finishDigest(actualDigest);
          removed();
        }
      }, [show]);
      return show ? (
        <>
          <TopikContent content={`[Download](asset:${name})`} previewAssets={adapter} />
          <Sentinel />
        </>
      ) : (
        <p>Removed</p>
      );
    }
    const page = (show: boolean) =>
      strict ? (
        <StrictMode>
          <Page show={show} />
        </StrictMode>
      ) : (
        <Page show={show} />
      );
    await act(async () => root.render(page(true)));
    await act(async () => {
      container.querySelector("button")!.click();
      await vi.waitFor(() => expect(hashing).toHaveBeenCalledTimes(1));
    });
    // act would flush passive cleanup and hide the interval this test exercises.
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    try {
      startTransition(() => root.render(page(false)));
      await afterRemoval;
      // Drain the adapter's promise chain without advancing the passive-effect task.
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(container.textContent).toBe("Removed");
      expect(passiveCleanup).toBe(false);
      expect(click).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    }
  },
);

test.each(["trusted tree", "inline resolver"] as const)(
  "loaded preview media survives a fresh but equivalent render: %s",
  async (mode) => {
    setup();
    const fetcher = vi.fn(async (url: URL) => mediaResponse(url));
    vi.stubGlobal("fetch", fetcher);
    const content = `![Hero](asset:${name})\n\n{% figure src="asset:${name}" alt="Figure" /%}`;
    const compiled = compileTopikContent(content);
    if (!compiled.ok) throw new Error("fixture must compile");
    const page = (label: string) =>
      mode === "trusted tree" ? (
        <div data-label={label}>
          {renderTrustedTopikTree(compiled.tree, {
            components: defaultTopikComponents,
            previewAssets: adapter,
          })}
        </div>
      ) : (
        <TopikContent
          content={content}
          previewAssets={adapter}
          resolveAsset={() => undefined}
          className={label}
        />
      );
    await act(async () => root.render(page("first")));
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(container.querySelectorAll("img")).toHaveLength(2);
    });
    const images = [...container.querySelectorAll("img")];
    // A synchronous act commits before the cached load settles, exposing any loading flash.
    act(() => root.render(page("second")));
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect([...container.querySelectorAll("img")]).toEqual(images);
    await act(async () => {});
    expect([...container.querySelectorAll("img")]).toEqual(images);
    expect(images.map((image) => image.getAttribute("src"))).toEqual([
      "blob:managed",
      "blob:managed",
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);

test("preview downloads hydrate and activate under StrictMode", async () => {
  setup();
  await act(async () => root.unmount());
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: URL) => mediaResponse(url));
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const content = (
    <StrictMode>
      <TopikContent content={`[Download](asset:${name})`} previewAssets={adapter} />
    </StrictMode>
  );
  container.innerHTML = renderToString(content);
  expect(container.querySelector("button")?.textContent).toBe("Download");
  await act(async () => {
    root = hydrateRoot(container, content);
  });
  await act(async () => {
    container.querySelector("button")!.click();
    await vi.waitFor(() => expect(click).toHaveBeenCalledTimes(1));
  });
  expect(errors).not.toHaveBeenCalled();
});

test("failed preview image recovers when the same mounted boundary retries via Activity", async () => {
  setup();
  const fetcher = vi
    .fn<(url: URL) => Promise<Response>>()
    .mockRejectedValueOnce(new Error("Temporary failure"))
    .mockImplementation(async (url) => mediaResponse(url));
  vi.stubGlobal("fetch", fetcher);
  const content = `![Hero](asset:${name})`;
  const render = (mode: "visible" | "hidden") => (
    <Activity mode={mode}>
      <TopikContent content={content} previewAssets={adapter} />
    </Activity>
  );
  await act(async () => root.render(render("visible")));
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.querySelector("img")).toBeNull();

  await act(async () => root.render(render("hidden")));
  await act(async () => root.render(render("visible")));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:managed");
  });
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test("failed preview video and poster recover when the same mounted boundary retries via Activity", async () => {
  setup();
  vi.stubGlobal("fetch", async (url: URL) => mediaResponse(url));
  const videoName = `auto-v1-${"c".repeat(51)}a`;
  const videoBytes = new Uint8Array([4, 5, 6]);
  const videoDigest = createHash("sha256").update(videoBytes).digest("hex");
  const videoAdapter = createPreviewAssetAdapter({
    origin: "http://localhost:50001",
    token: "preview-token",
    snapshot: {
      sessionId: "video-session",
      generation: 1,
      resources: [
        {
          type: "Asset",
          name,
          spec: {
            uri: `blobs/${digest}`,
            integrity: `sha256:${digest}`,
            size: bytes.byteLength,
            mediaType: "image/png",
          },
        },
        {
          type: "Asset",
          name: videoName,
          spec: {
            uri: `blobs/${videoDigest}`,
            integrity: `sha256:${videoDigest}`,
            size: videoBytes.byteLength,
            mediaType: "video/mp4",
          },
        },
      ],
      payloads: [
        {
          path: `blobs/${digest}`,
          integrity: `sha256:${digest}`,
          size: bytes.byteLength,
          mediaType: "image/png",
          assetNames: [name],
        },
        {
          path: `blobs/${videoDigest}`,
          integrity: `sha256:${videoDigest}`,
          size: videoBytes.byteLength,
          mediaType: "video/mp4",
          assetNames: [videoName],
        },
      ],
    },
  });
  try {
    const content = `{% video src="asset:${videoName}" poster="asset:${name}" title="Demo" /%}`;
    const render = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <TopikContent content={content} previewAssets={videoAdapter} />
      </Activity>
    );
    await act(async () => root.render(render("visible")));
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(container.querySelector("video")?.getAttribute("poster")).toBe("blob:managed");
    });

    // Simulate both poster decode error and streamed video error on the mounted instance.
    await act(async () => container.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(container.querySelector("video")?.getAttribute("poster")).toBeNull();
    await act(async () => container.querySelector("video")!.dispatchEvent(new Event("error")));
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.querySelector("video")).toBeNull();

    await act(async () => root.render(render("hidden")));
    await act(async () => root.render(render("visible")));
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(container.querySelector("video")?.getAttribute("poster")).toBe("blob:managed");
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    videoAdapter.dispose();
  }
});

test("revisiting a reused failed attributes object recovers without unmounting", async () => {
  setup();
  const fetcher = vi
    .fn<(url: URL) => Promise<Response>>()
    .mockRejectedValueOnce(new Error("Temporary failure"))
    .mockImplementation(async (url) => mediaResponse(url));
  vi.stubGlobal("fetch", fetcher);

  const firstImage = { src: previewAssetToken(adapter, name, "image.src"), alt: "First" };
  const secondImage = { src: previewAssetToken(adapter, otherName, "image.src"), alt: "Second" };
  const renderImage = (attributes: typeof firstImage, source: string) => (
    <PreviewMedia
      component={defaultTopikComponents.TopikImage}
      attributes={attributes}
      source={source}
    >
      {null}
    </PreviewMedia>
  );

  await act(async () => root.render(renderImage(firstImage, "first")));
  expect(container.querySelector('[role="alert"]')).not.toBeNull();

  await act(async () => root.render(renderImage(secondImage, "second")));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(container.querySelector("img")?.getAttribute("alt")).toBe("Second");
  });

  await act(async () => root.render(renderImage(firstImage, "first")));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(container.querySelector("img")?.getAttribute("alt")).toBe("First");
  });
  expect(container.querySelector('[role="alert"]')).toBeNull();

  // Also verify reused download link attributes recover after a click failure.
  fetcher.mockRejectedValueOnce(new Error("Download failure"));
  const firstDownload = { href: previewAssetToken(adapter, name, "link.href") };
  const secondDownload = { href: previewAssetToken(adapter, otherName, "link.href") };
  const renderDownload = (attributes: typeof firstDownload, label: string) => (
    <PreviewMedia
      component={defaultTopikComponents.TopikLink}
      attributes={attributes}
      source={label}
    >
      {label}
    </PreviewMedia>
  );

  await act(async () => root.render(renderDownload(firstDownload, "First")));
  await act(async () => container.querySelector("button")!.click());
  expect(container.querySelector('[role="alert"]')).not.toBeNull();

  await act(async () => root.render(renderDownload(secondDownload, "Second")));
  expect(container.querySelector("button")?.textContent).toBe("Second");

  await act(async () => root.render(renderDownload(firstDownload, "First")));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector("button")?.textContent).toBe("First");
});

test("failed preview download recovers when hidden and re-shown via Activity", async () => {
  setup();
  const fetcher = vi
    .fn<(url: URL) => Promise<Response>>()
    .mockRejectedValueOnce(new Error("Temporary failure"))
    .mockImplementation(async (url) => mediaResponse(url));
  vi.stubGlobal("fetch", fetcher);
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const content = `[Download](asset:${name})`;
  const render = (mode: "visible" | "hidden") => (
    <Activity mode={mode}>
      <TopikContent content={content} previewAssets={adapter} />
    </Activity>
  );

  await act(async () => root.render(render("visible")));
  await act(async () => container.querySelector("button")!.click());
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.querySelector("button")).toBeNull();

  await act(async () => root.render(render("hidden")));
  await act(async () => root.render(render("visible")));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector("button")?.textContent).toBe("Download");

  await act(async () => {
    container.querySelector("button")!.click();
    await vi.waitFor(() => expect(click).toHaveBeenCalledTimes(1));
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
