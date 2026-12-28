/** Most `children` lists a Wiki navigation may nest, the same as the codemod writes. */
export const WIKI_NAVIGATION_MAX_DEPTH = 32;

export const WIKI_NAVIGATION_DEPTH_MESSAGE = `Navigation must not nest more than ${WIKI_NAVIGATION_MAX_DEPTH} levels`;

/**
 * How deep the values of a Wiki configuration at the navigation limit nest. The root is at 1, the
 * `navigation` list at 2 and its entries at 3. Each level adds a `children` list and its entries,
 * and the fields of the innermost entry are one deeper.
 */
export const WIKI_CONFIGURATION_MAX_DEPTH = 3 + 2 * WIKI_NAVIGATION_MAX_DEPTH + 1;

/**
 * Whether unvalidated navigation nests deeper than the limit. Schema validation recurses, so this
 * runs first. It goes level by level and enters a list once per level, so neither a list that
 * contains itself nor one that is shared many times makes it slow.
 */
export function exceedsWikiNavigationDepth(navigation: unknown): boolean {
  let level = new Set<readonly unknown[]>(Array.isArray(navigation) ? [navigation] : []);
  for (let depth = 0; level.size > 0; depth++) {
    if (depth > WIKI_NAVIGATION_MAX_DEPTH) return true;
    const next = new Set<readonly unknown[]>();
    for (const nodes of level)
      for (const node of nodes) {
        if (typeof node !== "object" || node === null || !Object.hasOwn(node, "children")) continue;
        const { children } = node as { children: unknown };
        if (Array.isArray(children)) next.add(children);
      }
    level = next;
  }
  return false;
}
