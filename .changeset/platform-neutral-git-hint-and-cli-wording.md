---
"@topik/core": patch
"@topik/cli": patch
"@topik/codemod": patch
---

The `git-evidence-unavailable` message no longer names three Linux directories as the places to look for Git; it points to the trusted locations for the current platform, which also cover Homebrew, MacPorts, Nix and Git for Windows, and says where the manifest documentation lists them. `topik compile --out-dir ""` reports that `--out-dir` must not be an empty string instead of a sentence that read as a demand for a non-empty directory. `topik-codemod mintlify --help` describes the output as Topik content tags, the term the documentation uses, instead of directives.
