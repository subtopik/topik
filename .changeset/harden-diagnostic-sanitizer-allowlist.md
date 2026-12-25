---
"@topik/content": patch
---

Reconstruct diagnostics from an explicit allowlist in `sanitizeTopikContentDiagnostic` instead of copying unknown properties through a rest spread, and validate and bound `id`, `type`, `level`, `lines`, and `file` so unknown properties and malformed values cannot cross the sanitizer boundary. `id` and `type` are checked for shape and length, not against a list of known values, so identifier-like strings such as custom component names still pass through.
