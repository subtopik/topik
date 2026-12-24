/** Most `children` lists a Wiki navigation may nest, the same as the codemod writes. */
export const WIKI_NAVIGATION_MAX_DEPTH = 32;

export const WIKI_NAVIGATION_DEPTH_MESSAGE = `Navigation must not nest more than ${WIKI_NAVIGATION_MAX_DEPTH} levels`;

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
