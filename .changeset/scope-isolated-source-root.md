---
"@topik/core": patch
---

Scope `withIsolatedSourceRoot` using `AsyncLocalStorage` instead of a process-global `Set`. Concurrent reads outside an isolated scratch scope now retain ancestor Git repository checks, and overlapping or nested `withIsolatedSourceRoot` calls no longer clear each other's isolation on exit.
