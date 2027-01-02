---
"@topik/core": patch
---

Scope `withIsolatedSourceRoot` using `AsyncLocalStorage` instead of a process-global `Set`. Concurrent reads outside an isolated scratch scope now still apply the Git attributes above their root, and overlapping or nested `withIsolatedSourceRoot` calls no longer clear each other's isolation on exit.
