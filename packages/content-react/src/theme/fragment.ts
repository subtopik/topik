/** The element a URL fragment names, decoded like browsers do for fragment navigation. */
function fragmentTarget(view: Window): Element | null {
  const hash = view.location.hash.slice(1);
  if (!hash) return null;
  try {
    return view.document.getElementById(decodeURIComponent(hash));
  } catch {
    // Keep the fragment as written, as browsers do.
    return view.document.getElementById(hash);
  }
}

/** Whether a click is on a link that leads this window to the URL it already has. */
function repeatsNavigation(view: Window, event: MouseEvent): boolean {
  if (event.button !== 0) return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  // The path also holds links inside shadow roots, where `event.target` is only the host.
  const link = event
    .composedPath()
    .find((node) => ["a", "area"].includes((node as Element).localName)) as Element | undefined;
  // SVG links have no string `href` property and may still use `xlink:href`.
  const href =
    link?.getAttribute("href") ?? link?.getAttributeNS("http://www.w3.org/1999/xlink", "href");
  if (!link || href == null || link.hasAttribute("download")) return false;
  const target =
    link.getAttribute("target") ??
    view.document.querySelector("base[target]")?.getAttribute("target") ??
    "";
  const keyword = target.toLowerCase();
  const sameWindow =
    target === view.name ||
    keyword === "" ||
    keyword === "_self" ||
    (keyword === "_top" && view.top === view) ||
    (keyword === "_parent" && view.parent === view);
  if (!sameWindow) return false;
  try {
    return new URL(href, link.baseURI).href === view.location.href;
  } catch {
    return false;
  }
}

/** One pair of listeners per window, however many components the page has. */
const watchers = new WeakMap<Window, { updates: Set<() => void>; stop: () => void }>();

function listen(view: Window, updates: Set<() => void>): () => void {
  const updateAll = () => {
    for (const update of updates) update();
  };
  const handleClick = (event: MouseEvent) => {
    if (!repeatsNavigation(view, event)) return;
    // Any later listener may still prevent the click, so decide when all of them have run.
    view.setTimeout(() => {
      if (!event.defaultPrevented) updateAll();
    });
  };
  view.addEventListener("hashchange", updateAll);
  // Capturing, so a listener that stops the event does not hide it.
  view.addEventListener("click", handleClick, true);
  return () => {
    view.removeEventListener("hashchange", updateAll);
    view.removeEventListener("click", handleClick, true);
  };
}

/**
 * Calls `reveal` with the element the URL fragment names: now, when the fragment changes, and when
 * a link to the current fragment is clicked again, for which browsers fire no `hashchange`.
 * Returns a function that stops this.
 */
export function watchFragment(view: Window, reveal: (target: Element) => void): () => void {
  const update = () => {
    const target = fragmentTarget(view);
    if (target) reveal(target);
  };
  let watcher = watchers.get(view);
  if (!watcher) {
    const updates = new Set<() => void>();
    watcher = { updates, stop: listen(view, updates) };
    watchers.set(view, watcher);
  }
  const { stop, updates } = watcher;
  updates.add(update);
  update();
  return () => {
    updates.delete(update);
    if (updates.size > 0) return;
    stop();
    watchers.delete(view);
  };
}
