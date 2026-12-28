// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { TopikAccordion } from "./components";
import { TopikContent } from "./TopikContent";

let root: Root | undefined;
let container: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount(element: ReactNode) {
  root = createRoot(container);
  act(() => root?.render(element));
}

/** Clicks, and waits for the decision that follows the event. */
async function click(element: Element, init: MouseEventInit = {}) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
    await new Promise((resolve) => window.setTimeout(resolve, 5));
  });
}

/** Adds a link outside the Topik content, like one in a table of contents. */
function outsideLink(html: string): Element {
  const nav = document.createElement("nav");
  nav.innerHTML = html;
  document.body.append(nav);
  return nav.querySelector("[data-click]") ?? nav.querySelector("a")!;
}

function tab(name: string): HTMLElement {
  return [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (element) => element.textContent === name,
  )!;
}

function isSelected(name: string): boolean {
  return tab(name).getAttribute("aria-selected") === "true";
}

const tabs = [
  "[go](#two)",
  "",
  "{% tabs %}",
  '{% tab title="A" %}',
  "## One",
  "{% /tab %}",
  '{% tab title="B" %}',
  "## Two",
  "",
  "### Über uns",
  "{% /tab %}",
  "{% /tabs %}",
].join("\n");

/** Loads the page at a fragment in tab B, then hides it by selecting tab A. */
async function mountWithHiddenTarget(url = "/#two", element = <TopikContent content={tabs} />) {
  window.history.replaceState(null, "", url);
  mount(element);
  expect(isSelected("B")).toBe(true);
  await click(tab("A"));
  expect(isSelected("B")).toBe(false);
}

describe("repeated clicks on a link to the current fragment", () => {
  it("selects the tab again and scrolls once its panel is visible", async () => {
    // The earliest frame a browser could run: at once.
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) => {
      frame(0);
      return 0;
    });
    await mountWithHiddenTarget();
    const target = document.getElementById("two")!;
    const hiddenWhenScrolled: boolean[] = [];
    target.scrollIntoView = () => hiddenWhenScrolled.push(target.closest("[hidden]") !== null);

    await click(container.querySelector('a[href="#two"]')!);
    expect(isSelected("B")).toBe(true);
    expect(hiddenWhenScrolled).toEqual([false]);

    // The browser cannot scroll to a target that a closed parent hid, so scroll again.
    await click(container.querySelector('a[href="#two"]')!);
    expect(hiddenWhenScrolled).toEqual([false, false]);
  });

  it.each([
    ["a link outside the content", "/#two", '<a href="#two">Two</a>'],
    ["an element inside the link", "/#two", '<a href="#two"><b data-click>Two</b></a>'],
    ["an absolute URL", "/#two", `<a href="${window.location.origin}/#two">Two</a>`],
    ["an explicit _self target", "/#two", '<a href="#two" target="_self">Two</a>'],
    ["a _top target outside a frame", "/#two", '<a href="#two" target="_top">Two</a>'],
    ["a _parent target outside a frame", "/#two", '<a href="#two" target="_PARENT">Two</a>'],
    ["an image map", "/#two", '<map><area href="#two" data-click></map>'],
    ["a query that is current", "/?q=1#two", '<a href="?q=1#two">Two</a>'],
    ["an SVG link", "/#two", '<svg><a href="#two"><text data-click>Two</text></a></svg>'],
    ["an xlink:href", "/#two", '<svg><a xlink:href="#two"><text data-click>Two</text></a></svg>'],
    ["a non-ASCII fragment", "/#%C3%BCber-uns", '<a href="#über-uns">Über uns</a>'],
    ["an encoded fragment", "/#über-uns", '<a href="#%C3%BCber-uns">Über uns</a>'],
  ])("reveals for %s", async (_name, url, html) => {
    await mountWithHiddenTarget(url);
    await click(outsideLink(html));
    expect(isSelected("B")).toBe(true);
  });

  it.each<[string, string, MouseEventInit?]>([
    ["Ctrl", '<a href="#two">Two</a>', { ctrlKey: true }],
    ["Meta", '<a href="#two">Two</a>', { metaKey: true }],
    ["Shift", '<a href="#two">Two</a>', { shiftKey: true }],
    ["Alt", '<a href="#two">Two</a>', { altKey: true }],
    ["another button", '<a href="#two">Two</a>', { button: 1 }],
    ["another window", '<a href="#two" target="_blank">Two</a>'],
    ["another window as the default", '<base target="_blank"><a href="#two">Two</a>'],
    ["a download", '<a href="#two" download>Two</a>'],
    ["another page", '<a href="/other#two">Two</a>'],
    ["another query", '<a href="?q=1#two">Two</a>'],
    ["another fragment", '<a href="#one">One</a>'],
    ["no fragment", '<a href="/">Home</a>'],
    ["an invalid URL", '<a href="http://[#two">Two</a>'],
    ["no href", "<a>Two</a>"],
    ["no link", "<b data-click>Two</b>"],
  ])("ignores a click with %s", async (_name, html, init) => {
    await mountWithHiddenTarget();
    const link = outsideLink(html);
    // Stop the navigation, which jsdom cannot do, but let the click look as if nobody had.
    window.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        Object.defineProperty(event, "defaultPrevented", { value: false });
      },
      { once: true },
    );
    await click(link, init);
    expect(isSelected("B")).toBe(false);
  });

  it("reveals for a target that names this window", async () => {
    vi.spyOn(window, "name", "get").mockReturnValue("Docs");
    await mountWithHiddenTarget();
    await click(outsideLink('<a href="#two" target="Docs">Two</a>'));
    expect(isSelected("B")).toBe(true);
  });

  it("leaves a click that the application handled alone", async () => {
    const onNavigateLink = vi.fn(() => true);
    await mountWithHiddenTarget(
      "/#two",
      <TopikContent content={tabs} onNavigateLink={onNavigateLink} />,
    );
    await click(container.querySelector('a[href="#two"]')!);
    expect(onNavigateLink).toHaveBeenCalledOnce();
    expect(isSelected("B")).toBe(false);
  });

  it("leaves a click alone that a later listener prevents", async () => {
    await mountWithHiddenTarget();
    window.addEventListener("click", (event) => event.preventDefault(), { once: true });
    await click(outsideLink('<a href="#two">Two</a>'));
    expect(isSelected("B")).toBe(false);
  });

  it("reveals when the application stops the click from bubbling", async () => {
    await mountWithHiddenTarget();
    const link = outsideLink('<a href="#two">Two</a>');
    link.addEventListener("click", (event) => event.stopPropagation());
    await click(link);
    expect(isSelected("B")).toBe(true);
  });

  it("does not reveal after an unmount that follows the click", async () => {
    await mountWithHiddenTarget();
    const lookup = vi.spyOn(document, "getElementById");
    const link = outsideLink('<a href="#two">Two</a>');
    link.addEventListener("click", () => act(() => root?.unmount()));
    lookup.mockClear();
    await click(link);
    root = undefined;
    expect(lookup).not.toHaveBeenCalled();
  });

  it("opens a closed accordion and the tabs around and inside it", async () => {
    window.history.replaceState(null, "", "/#deep");
    const nested = [
      "{% tabs %}",
      '{% tab title="A" %}',
      "First.",
      "{% /tab %}",
      '{% tab title="B" %}',
      '{% accordion title="More" %}',
      "{% tabs %}",
      '{% tab title="C" %}',
      "Third.",
      "{% /tab %}",
      '{% tab title="D" %}',
      "## Deep",
      "{% /tab %}",
      "{% /tabs %}",
      "{% /accordion %}",
      "{% /tab %}",
      "{% /tabs %}",
    ].join("\n");
    mount(<TopikContent content={nested} />);
    const details = container.querySelector("details")!;
    await click(tab("C"));
    act(() => {
      details.open = false;
      details.dispatchEvent(new Event("toggle"));
    });
    await click(tab("A"));

    await click(outsideLink('<a href="#deep">Deep</a>'));
    expect([isSelected("B"), details.open, isSelected("D")]).toEqual([true, true, true]);
  });

  it("shares its listeners and removes them with the last component", () => {
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    const watched = (calls: unknown[][]) =>
      calls.filter(([type]) => type === "click" || type === "hashchange");
    const accordion = <TopikAccordion title="More">Body</TopikAccordion>;
    mount([<TopikContent content={tabs} key="tabs" />, <div key="more">{accordion}</div>]);
    expect(watched(added.mock.calls)).toHaveLength(2);
    act(() => root?.render([<div key="more">{accordion}</div>]));
    expect(watched(removed.mock.calls)).toEqual([]);
    act(() => root?.unmount());
    root = undefined;
    expect(watched(removed.mock.calls)).toEqual(watched(added.mock.calls));
  });
});
