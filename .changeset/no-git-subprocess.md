---
"@topik/core": patch
"@topik/cli": patch
---

The compiler no longer runs Git. It reads `.gitattributes` files itself, in the project and in the directories above it up to the top of the checkout, and matches their patterns as Git does. Projects compile in a checkout without Git installed, in a checkout owned by another user, and when the project directory is itself a submodule.

Breaking: the `gitExecutable` option of `compile()`, `lint()`, `watch()`, `readPortableAssetFile()` and the standalone compilers is removed, and so are the `git-evidence-unavailable` and `git-repository-untrusted` reasons. Attributes set only in `.git/info/attributes`, in a file named by `core.attributesFile`, or in a `.gitattributes` that is not checked out no longer count.
