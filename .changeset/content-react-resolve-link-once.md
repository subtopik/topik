---
"@topik/content-react": patch
---

`resolveLink` now receives every authored link and card destination exactly once, however the content is rendered:

- `renderTopikMarkdown`, `renderTopikContent` and `renderTrustedTopikTree` apply it to ordinary links and cards, not only to `ref://` links.
- Custom `TopikLink` and `TopikCard` components receive the resolved URL as `href` for ordinary links too, and no longer receive the internal `__topikResolvedHref` prop. Calling `onNavigateLink` with that `href` still reports the authored destination.
- URLs returned by `resolveAsset` no longer reach `resolveLink` or `onNavigateLink`.
- An ordinary link keeps its authored URL when `resolveLink` throws, instead of losing its link.
