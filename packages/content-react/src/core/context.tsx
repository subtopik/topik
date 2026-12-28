"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import {
  getTopikComponents,
  type TopikAssetResolver,
  type TopikColorScheme,
  type TopikComponentMap,
  type TopikComponentOverrides,
  type TopikLinkHandler,
  type TopikLinkRenderer,
  type TopikLinkResolver,
} from "./components";

const defaultTopikComponents = getTopikComponents();

export interface TopikContentContextValue {
  colorScheme?: TopikColorScheme;
  components: TopikComponentMap;
  componentOverrides?: TopikComponentOverrides;
  onNavigateLink?: TopikLinkHandler;
  resolveAsset?: TopikAssetResolver;
  resolveLink?: TopikLinkResolver;
  renderLink?: TopikLinkRenderer;
}

const TopikContentContext = createContext<TopikContentContextValue | undefined>(undefined);

export interface TopikContentProviderProps {
  children: ReactNode;
  colorScheme?: TopikColorScheme;
  components?: TopikComponentOverrides;
  onNavigateLink?: TopikLinkHandler;
  resolveAsset?: TopikAssetResolver;
  resolveLink?: TopikLinkResolver;
  renderLink?: TopikLinkRenderer;
}

export function TopikContentProvider({
  children,
  colorScheme,
  components,
  onNavigateLink,
  resolveAsset,
  resolveLink,
  renderLink,
}: TopikContentProviderProps) {
  const value = useMemo(
    () => ({
      colorScheme,
      components: getTopikComponents(components),
      componentOverrides: components,
      onNavigateLink,
      resolveAsset,
      resolveLink,
      renderLink,
    }),
    [colorScheme, components, onNavigateLink, renderLink, resolveAsset, resolveLink],
  );

  return <TopikContentContext.Provider value={value}>{children}</TopikContentContext.Provider>;
}

export function useTopikComponents(): TopikComponentMap {
  return useContext(TopikContentContext)?.components ?? defaultTopikComponents;
}

export function useTopikAssetResolver(): TopikAssetResolver | undefined {
  return useContext(TopikContentContext)?.resolveAsset;
}

/** Inside a rendered link or card, the handler reports that link's URL as authored. */
export function useTopikLinkHandler(): TopikLinkHandler | undefined {
  return useAuthoredLinkHandler(useContext(TopikContentContext)?.onNavigateLink);
}

/** Inside a rendered link or card, the resolver returns that link's resolved URL unchanged. */
export function useTopikLinkResolver(): TopikLinkResolver | undefined {
  return useResolveLinkOnce(useContext(TopikContentContext)?.resolveLink);
}

export function useTopikLinkRenderer(): TopikLinkRenderer | undefined {
  return useContext(TopikContentContext)?.renderLink;
}

export function useTopikContentContextValue(): TopikContentContextValue | undefined {
  return useContext(TopikContentContext);
}

/** @internal The renderer's resolution of one link or card. */
export interface ResolvedTopikLink {
  /** The browser URL the component receives, or undefined when the resolver returned an unsafe one. */
  href?: string;
  /** The URL for `onNavigateLink`; resolved asset URLs have none. */
  destination?: string;
}

// Context, not a prop: it reaches a themed component inside a custom one that forwards only
// `href`, never reaches the DOM, and content cannot forge it.
const ResolvedTopikLinkContext = createContext<ResolvedTopikLink | undefined>(undefined);

/** @internal A component, because a server component cannot render a bare context provider. */
export function ResolvedTopikLinkProvider({
  children,
  link,
}: {
  children: ReactNode;
  link?: ResolvedTopikLink;
}) {
  return (
    <ResolvedTopikLinkContext.Provider value={link}>{children}</ResolvedTopikLinkContext.Provider>
  );
}

/** @internal The enclosing link's resolution, when `href` is what the renderer passed to it. */
export function useResolvedTopikLink(href: unknown): ResolvedTopikLink | undefined {
  const link = useContext(ResolvedTopikLinkContext);
  return link?.href === href ? link : undefined;
}

/** @internal Keep a custom component from resolving the URL it received a second time. */
export function useResolveLinkOnce(
  resolveLink: TopikLinkResolver | undefined,
): TopikLinkResolver | undefined {
  const link = useContext(ResolvedTopikLinkContext);
  const isResolved = link !== undefined;
  const resolved = link?.href;
  return useMemo(
    () =>
      resolveLink === undefined || !isResolved
        ? resolveLink
        : // Without a URL, the resolver returned an unsafe one; it is not asked again.
          (href: string) => (href === resolved ? href : resolveLink(href)),
    [resolveLink, isResolved, resolved],
  );
}

/** @internal Let a custom component pass the URL it received to `onNavigateLink`. */
export function useAuthoredLinkHandler(
  onNavigateLink: TopikLinkHandler | undefined,
): TopikLinkHandler | undefined {
  const link = useContext(ResolvedTopikLinkContext);
  const isResolved = link !== undefined;
  const resolved = link?.href;
  const destination = link?.destination;
  return useMemo(() => {
    if (!onNavigateLink || !isResolved || resolved === destination) return onNavigateLink;
    return (href, event) => {
      if (href !== resolved) return onNavigateLink(href, event);
      // A resolved asset has no destination: the browser opens it. A rejected link has no URL.
      return resolved === undefined || destination === undefined
        ? false
        : onNavigateLink(destination, event);
    };
  }, [onNavigateLink, isResolved, resolved, destination]);
}

const TopikRenderedColorSchemeContext = createContext<TopikColorScheme | undefined>(undefined);

/** @internal The scheme a `TopikContent` root renders with, for components inside that root. */
export const TopikRenderedColorSchemeProvider = TopikRenderedColorSchemeContext.Provider;

/** @internal The enclosing content root's scheme, else the provider's, else undefined. */
export function useTopikColorScheme(): TopikColorScheme | undefined {
  const rendered = useContext(TopikRenderedColorSchemeContext);
  const provided = useContext(TopikContentContext)?.colorScheme;
  return rendered ?? provided;
}
