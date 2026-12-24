---
"@topik/core": patch
---

Git checks on a checkout never fetch missing objects, so a partial clone's own configuration cannot run a command or use the network while its files are read. A file fails with `git-evidence-unavailable` when a tracked `.gitattributes` file that applies to it is missing from both the worktree and the local repository.
