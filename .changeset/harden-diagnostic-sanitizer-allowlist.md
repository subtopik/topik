---
"@topik/content": patch
---

Reconstruct diagnostics from an explicit allowlist in `sanitizeTopikContentDiagnostic` instead of copying unknown properties through a rest spread, and validate and bound `id`, `type`, `level`, `lines`, and `file` so malformed or unexpected upstream fields cannot leak across the sanitizer boundary.
