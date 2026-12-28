// @vitest-environment jsdom
import { ContentTag } from "@topik/content";
import { act, Children, isValidElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { TopikComponentProps, TopikLinkHandler } from "../core/components";
import { TopikContentProvider, useTopikLinkHandler, useTopikLinkResolver } from "../core/context";
import {
  compileTopikContent,
  renderTopikContent,
  renderTopikMarkdown,
  renderTrustedTopikTree,
  resolveTopikAssetReferences,
  type RenderTopikContentOptions,
} from "../core/render";
import { defaultTopikComponents, TopikCard, TopikLink } from "./components";
import { TopikContent } from "./TopikContent";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

type RenderOptions = Omit<RenderTopikContentOptions, "onDiagnostic">;

const themed = ({ components, ...options }: RenderOptions) => ({
  ...options,
  components: { ...defaultTopikComponents, ...components },
});

const entryPoints: [string, (source: string, options: RenderOptions) => ReactNode][] = [
  ["renderTopikMarkdown", (source, options) => renderTopikMarkdown(source, themed(options))],
  [
    "renderTopikContent",
    (source, options) => renderTopikContent(compileTopikContent(source), themed(options)),
  ],
  [
    "renderTrustedTopikTree",
    (source, options) => {
      const result = compileTopikContent(source);
      if (!result.ok) throw new Error("Invalid test content");
      return renderTrustedTopikTree(result.tree, themed(options));
    },
  ],
  ["TopikContent", (source, options) => <TopikContent content={source} {...options} />],
];

const assetName = `auto-v1-${"a".repeat(52)}`;
const prefix = (href: string) => `/en${href}`;

let container: HTMLElement | undefined;
let root: Root | undefined;

function mount(element: ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(element));
  return container;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

function hrefs(element: ReactNode): (string | null)[] {
  const template = document.createElement("template");
  template.innerHTML = renderToStaticMarkup(element);
  return [...template.content.querySelectorAll("a")].map((anchor) => anchor.getAttribute("href"));
}

describe.each(entryPoints)("link resolution through %s", (_name, render) => {
  it.each([false, true])("resolves every destination exactly once (provider: %s)", (provider) => {
    const resolveLink = vi.fn((href: string) =>
      href.startsWith("ref:") ? "/guides/g" : `/en${href}`,
    );
    const source =
      '[a](/x) [b](ref://guide/g) [c](#part) [d](assets/x.pdf)\n\n{% card title="c" href="/y" %}\n[e](/z)\n{% /card %}';
    // The provider's resolver must not run again on what the renderer resolved.
    const element = (
      <TopikContentProvider resolveLink={provider ? resolveLink : undefined}>
        {render(source, { resolveLink })}
      </TopikContentProvider>
    );
    expect(hrefs(element)).toEqual([
      "/en/x",
      "/guides/g",
      "/en#part",
      "/enassets/x.pdf",
      "/en/y",
      "/en/z",
    ]);
    expect(resolveLink.mock.calls.map(([href]) => href).sort()).toEqual(
      ["/x", "ref://guide/g", "#part", "assets/x.pdf", "/y", "/z"].sort(),
    );
  });

  it("leaves generated footnote links alone", () => {
    const resolveLink = vi.fn(prefix);
    expect(hrefs(render("Text[^1]\n\n[^1]: Note", { resolveLink }))).toEqual(["#fn:1", "#fnref:1"]);
    expect(resolveLink).not.toHaveBeenCalled();
  });

  it("resolves once for custom components, however they use the destination", () => {
    const received: TopikComponentProps[] = [];
    const custom = {
      plain: ({ children, ...props }: TopikComponentProps) => {
        received.push(props);
        return <a href={props.href as string}>{children}</a>;
      },
      wrapper: ({ children, href }: TopikComponentProps) => (
        <TopikLink href={href}>{children}</TopikLink>
      ),
      hook: function HookLink({ children, href }: TopikComponentProps) {
        const resolve = useTopikLinkResolver();
        return <a href={resolve?.(href as string)}>{children}</a>;
      },
      prop: ({ children, href, resolveLink }: TopikComponentProps) => (
        <a
          href={typeof resolveLink === "function" ? resolveLink(href as string) : (href as string)}
        >
          {children}
        </a>
      ),
    };
    for (const component of Object.values(custom)) {
      const element = (
        <TopikContentProvider resolveLink={prefix}>
          {render('[a](/x)\n\n{% card title="c" href="/y" /%}', {
            components: { TopikLink: component, TopikCard: component },
            resolveLink: prefix,
          })}
        </TopikContentProvider>
      );
      expect(hrefs(element)).toEqual(["/en/x", "/en/y"]);
    }
    for (const props of received) {
      expect(Object.keys(props).filter((key) => key.startsWith("__"))).toEqual([]);
    }
  });

  it("still resolves other links that a custom component adds", () => {
    const element = (
      <TopikContentProvider resolveLink={prefix}>
        {render("[a](/x)", {
          components: { TopikLink: () => <TopikLink href="/other">Other</TopikLink> },
          resolveLink: prefix,
        })}
      </TopikContentProvider>
    );
    expect(hrefs(element)).toEqual(["/en/other"]);
  });

  it("keeps resolved asset URLs from the link hooks", () => {
    const resolveLink = vi.fn(prefix);
    const onNavigateLink = vi.fn((_href: string) => true);
    const dom = mount(
      <TopikContentProvider resolveLink={resolveLink} onNavigateLink={onNavigateLink}>
        {render(`[pdf](asset:${assetName}) [p](/docs)`, {
          resolveAsset: () => "/assets/x.pdf",
          resolveLink,
        })}
      </TopikContentProvider>,
    );
    dom.addEventListener("click", (event) => event.preventDefault());
    const anchors = [...dom.querySelectorAll("a")];
    expect(anchors.map((anchor) => anchor.getAttribute("href"))).toEqual([
      "/assets/x.pdf",
      "/en/docs",
    ]);
    for (const anchor of anchors) act(() => anchor.click());
    expect(new Set(resolveLink.mock.calls.map(([href]) => href))).toEqual(new Set(["/docs"]));
    expect(onNavigateLink.mock.calls.map(([href]) => href)).toEqual(["/docs"]);
  });

  it("gives onNavigateLink the authored destination from custom components", () => {
    const onNavigateLink = vi.fn((_href: string) => true);
    const results: unknown[] = [];
    function Custom({ children, href, onNavigateLink: fromProp }: TopikComponentProps) {
      const fromHook = useTopikLinkHandler();
      return (
        <button
          onClick={(event) => {
            const click = event as unknown as Parameters<TopikLinkHandler>[1];
            for (const handler of [fromProp as TopikLinkHandler | undefined, fromHook]) {
              if (!handler) continue;
              results.push(handler(href as string, click));
              handler("/other", click);
            }
          }}
        >
          {children}
        </button>
      );
    }
    const buttons = (source: string) => {
      const dom = mount(
        <TopikContentProvider onNavigateLink={onNavigateLink}>
          {render(source, {
            components: { TopikLink: Custom, TopikCard: Custom },
            resolveAsset: () => "/assets/x.pdf",
            resolveLink: (href) => (href.startsWith("ref:") ? "/guides/g" : prefix(href)),
          })}
        </TopikContentProvider>,
      );
      for (const button of dom.querySelectorAll("button")) act(() => button.click());
      act(() => root?.unmount());
      dom.remove();
      const handled = new Set(onNavigateLink.mock.calls.map(([href]) => href));
      onNavigateLink.mockClear();
      return [handled, new Set(results.splice(0))];
    };
    expect(buttons("[a](/docs)")).toEqual([new Set(["/docs", "/other"]), new Set([true])]);
    expect(buttons('{% card title="c" href="/docs" /%}')).toEqual([
      new Set(["/docs", "/other"]),
      new Set([true]),
    ]);
    expect(buttons("[r](ref://guide/g)")).toEqual([
      new Set(["/guides/g", "/other"]),
      new Set([true]),
    ]);
    // Not handled, so the component leaves the asset to the browser.
    expect(buttons(`[pdf](asset:${assetName})`)).toEqual([new Set(["/other"]), new Set([false])]);
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("private route failure");
      },
    ],
    ["returns undefined", () => undefined],
  ])("keeps ordinary destinations when the resolver %s", (_case, resolveLink) => {
    const onLinkDiagnostic = vi.fn();
    const source = '[p](/docs) [r](ref://guide/g)\n\n{% card title="c" href="/y" /%}';
    const dom = mount(render(source, { resolveLink, onLinkDiagnostic }));
    expect([...dom.querySelectorAll("a")].map((anchor) => anchor.getAttribute("href"))).toEqual([
      "/docs",
      "/y",
    ]);
    expect(onLinkDiagnostic.mock.calls.map(([{ id }]) => id)).toEqual([
      "TOPIK_RESOURCE_REFERENCE_UNRESOLVED",
    ]);
  });

  it.each(["javascript:alert(1)", "java\nscript:alert(1)", "data:text/html,x", "//evil.test", ""])(
    "removes links when the resolver returns the unsafe URL %j",
    (unsafe) => {
      const received: unknown[] = [];
      const source = '[a](/x)\n\n{% card title="" href="/y" /%}';
      const element = render(source, { resolveLink: () => unsafe });
      expect(hrefs(element)).toEqual([]);
      // An untitled card keeps its authored destination as its label.
      expect(renderToStaticMarkup(element)).toContain("/y");
      const Probe = ({ href }: TopikComponentProps) => {
        received.push(href);
        return null;
      };
      renderToStaticMarkup(
        render(source, {
          components: { TopikLink: Probe, TopikCard: Probe },
          resolveLink: () => unsafe,
        }),
      );
      expect(received).toEqual([undefined, undefined]);
    },
  );

  it("does not ask the resolver again for a URL it had rejected", () => {
    const resolveLink = vi.fn((href: string) => (href === "/x" ? "javascript:alert(1)" : "/again"));
    const onNavigateLink = vi.fn(() => true);
    const results: unknown[] = [];
    const Custom = ({ href, ...props }: TopikComponentProps) => {
      const fromHook = useTopikLinkResolver();
      const handler = useTopikLinkHandler();
      const fromProp = props.resolveLink as typeof fromHook;
      for (const resolver of [fromProp, fromHook])
        if (resolver) results.push(resolver(href as string));
      if (handler) results.push(handler(href as string, {} as Parameters<TopikLinkHandler>[1]));
      return null;
    };
    renderToStaticMarkup(
      <TopikContentProvider resolveLink={resolveLink} onNavigateLink={onNavigateLink}>
        {render("[a](/x)", { components: { TopikLink: Custom }, resolveLink })}
      </TopikContentProvider>,
    );
    expect(new Set(results)).toEqual(new Set([undefined, false]));
    expect(resolveLink.mock.calls).toEqual([["/x"]]);
    expect(onNavigateLink).not.toHaveBeenCalled();
  });

  it("resolves a component's own link in a card's body, even to the card's URL", () => {
    const components = { TopikCallout: () => <TopikLink href="/en/x">inner</TopikLink> };
    const source =
      '{% card title="c" href="/x" %}\n{% callout %}\nBody\n{% /callout %}\n{% /card %}';
    const element = (
      <TopikContentProvider resolveLink={prefix}>
        {render(source, { components, resolveLink: prefix })}
      </TopikContentProvider>
    );
    expect(hrefs(element)).toEqual(["/en/x", "/en/en/x"]);
  });

  it("passes a custom card its body blocks one by one", () => {
    const counts: number[] = [];
    const TopikCardProbe = ({ children }: TopikComponentProps) => {
      counts.push(Children.toArray(children).filter(isValidElement).length);
      return null;
    };
    const source = '{% card title="c" href="/x" %}\nOne\n\nTwo\n{% /card %}';
    renderToStaticMarkup(render(source, { components: { TopikCard: TopikCardProbe } }));
    expect(counts).toEqual([2]);
  });

  it("keeps the state of a card's body when a resolver is added", () => {
    const source =
      '{% card title="c" href="/y" %}\n{% accordion title="More" %}\nBody\n{% /accordion %}\n{% /card %}';
    const dom = mount(render(source, {}));
    const details = dom.querySelector("details");
    act(() => root?.render(render(source, { resolveLink: prefix })));
    expect(dom.querySelector("a")?.getAttribute("href")).toBe("/en/y");
    expect(dom.querySelector("details")).toBe(details);
  });

  it("labels an untitled card with its authored destination", () => {
    const element = render('{% card title="" href="/docs" /%}', { resolveLink: prefix });
    expect(hrefs(element)).toEqual(["/en/docs"]);
    expect(renderToStaticMarkup(element)).toContain(">/docs</span>");
  });
});

describe("themed links used on their own", () => {
  it.each([
    undefined,
    () => undefined,
    () => {
      throw new Error("failure");
    },
    () => Symbol("not a URL") as unknown as string,
  ])("never link to an unresolved asset", (resolveLink) => {
    const href = `asset:${assetName}`;
    expect(
      hrefs(
        <>
          <TopikLink href={href} resolveLink={resolveLink}>
            pdf
          </TopikLink>
          <TopikCard href={href} resolveLink={resolveLink} title="pdf" />
        </>,
      ),
    ).toEqual([]);
  });
});

describe("link resolution of trusted trees", () => {
  const unsafe = "javascript:alert(1)";

  it.each([
    undefined,
    prefix,
    () => undefined,
    () => {
      throw new Error("failure");
    },
  ])("never renders or resolves an unsafe authored URL, even with a forged marker", (resolver) => {
    const resolveLink = resolver && vi.fn(resolver);
    const tree = ["TopikLink", "TopikCard"].map(
      (name) => new ContentTag(name, { href: unsafe, __topikResolvedHref: true }, ["x"]),
    );
    const html = renderToStaticMarkup(
      <TopikContentProvider resolveLink={resolveLink}>
        {renderTrustedTopikTree(tree, { components: { TopikLink, TopikCard }, resolveLink })}
      </TopikContentProvider>,
    );
    expect(html).not.toContain("href");
    expect(html).not.toContain("javascript");
    if (resolveLink) expect(resolveLink).not.toHaveBeenCalled();
  });

  it("uses a provider's resolver once when the options have none", () => {
    const element = (
      <TopikContentProvider resolveLink={prefix}>
        {renderTopikMarkdown(`[a](/x) [pdf](asset:${assetName})`, {
          components: { TopikLink },
          resolveAsset: () => "/assets/x.pdf",
        })}
      </TopikContentProvider>
    );
    expect(hrefs(element)).toEqual(["/en/x", "/assets/x.pdf"]);
  });

  it("keeps a standalone link when its resolver throws", () => {
    const resolveLink = () => {
      throw new Error("failure");
    };
    expect(hrefs(<TopikLink href="/x" resolveLink={resolveLink} />)).toEqual(["/x"]);
    expect(hrefs(<TopikLink href="ref://guide/g" resolveLink={resolveLink} />)).toEqual([]);
    expect(hrefs(<TopikLink href="javascript:alert(1)" resolveLink={resolveLink} />)).toEqual([]);
  });

  it("ignores a forged marker on a safe URL", () => {
    const tree = new ContentTag("TopikLink", { href: "/x", __topikResolvedHref: true }, ["x"]);
    const element = renderTrustedTopikTree(tree, {
      components: { TopikLink },
      resolveLink: prefix,
    });
    expect(hrefs(element)).toEqual(["/en/x"]);
  });

  it("does not resolve links again in a tree whose references are already resolved", () => {
    const tree = resolveTopikAssetReferences(
      [
        new ContentTag("TopikLink", { href: "/x" }, ["x"]),
        new ContentTag("TopikLink", { href: `asset:${assetName}` }, ["pdf"]),
      ],
      () => "/assets/x.pdf",
      { resolveLink: prefix },
    );
    const element = renderTrustedTopikTree(tree, {
      components: { TopikLink },
      resolveLink: prefix,
    });
    expect(hrefs(element)).toEqual(["/en/x", "/assets/x.pdf"]);
  });

  it.each(["TopikLink", "TopikCard"])("keeps the resolved URL of a %s on a second pass", (name) => {
    const resolveLink = vi.fn((href: string) =>
      href === "/none" ? undefined : "http://localhost:3000/test",
    );
    const onDiagnostic = vi.fn();
    const diagnostics = {
      onAssetDiagnostic: onDiagnostic,
      onLinkDiagnostic: onDiagnostic,
      onNavigationDiagnostic: onDiagnostic,
    };
    const tree = resolveTopikAssetReferences(
      ["/x", "ref://guide/g", "/none"].map((href) => new ContentTag(name, { href }, ["x"])),
      undefined,
      { resolveLink },
    );
    const element = renderTrustedTopikTree(tree, {
      components: { TopikLink, TopikCard },
      resolveLink,
      ...diagnostics,
    });
    expect(hrefs(element)).toEqual([
      "http://localhost:3000/test",
      "http://localhost:3000/test",
      "/none",
    ]);
    expect(resolveLink).toHaveBeenCalledTimes(3);
    expect(onDiagnostic).not.toHaveBeenCalled();
  });

  it.each(["/assets/x.pdf", "https://cdn.example.com/x.pdf?v=1", "files/x.pdf"])(
    "keeps the resolved asset URL %s on a second pass",
    (url) => {
      const tree = resolveTopikAssetReferences(
        new ContentTag("TopikLink", { href: `asset:${assetName}` }, ["x"]),
        () => url,
      );
      const options = { components: { TopikLink }, resolveLink: prefix };
      expect(hrefs(renderTrustedTopikTree(tree, options))).toEqual([url]);
    },
  );

  it.each(["TopikLink", "TopikCard"])("checks a %s changed after the first pass", (name) => {
    const change = (href: string) => {
      const tree = resolveTopikAssetReferences(
        new ContentTag(name, { href: "/x" }, ["x"]),
        undefined,
        { resolveLink: prefix },
      );
      tree.attributes.href = href;
      return hrefs(
        renderTrustedTopikTree(tree, {
          components: { TopikLink, TopikCard },
          resolveLink: prefix,
        }),
      );
    };
    expect(change("javascript:alert(1)")).toEqual([]);
    expect(change("/changed")).toEqual(["/en/changed"]);
  });

  it("rejects the marker in authored source", () => {
    const source = '{% card title="c" href="/y" __topikResolvedHref=true /%}';
    expect(compileTopikContent(source).ok).toBe(false);
  });
});

it("keeps the handler of a custom component stable when the resolver is replaced", () => {
  const handlers = new Set<unknown>();
  const Custom = ({ onNavigateLink }: TopikComponentProps) => {
    handlers.add(onNavigateLink);
    return null;
  };
  const onNavigateLink = () => true;
  const page = () => (
    <TopikContent
      content="[a](/x)"
      components={{ TopikLink: Custom }}
      onNavigateLink={onNavigateLink}
      resolveLink={(href) => prefix(href)}
    />
  );
  mount(page());
  act(() => root?.render(page()));
  expect(handlers.size).toBe(1);
});
