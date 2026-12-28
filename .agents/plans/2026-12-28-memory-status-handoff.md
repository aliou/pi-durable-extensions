# Memory extension status handoff

**Status: parked on 2026-12-28.** The implementation is committed on `feat/memory`. The branch is pushed to `origin`, but it is not merged, not released, and Earl does not use it.

Read [2026-12-24-memory-extension-handoff.md](2026-12-24-memory-extension-handoff.md) for the full description of what `packages/memory` does, the Earl integration work, and the known limitations. Read [2026-12-24-memory-hooks-handoff.md](2026-12-24-memory-hooks-handoff.md) before touching `packages/memory/src/hooks.ts`.

## Design question that is still open

When the tool hooks should reconcile files, how conflicts should reach the agent, and how memory is prepared after a restart. The hooks handoff is parked: the user rejected its recommendation without stating why, and no option in it is accepted. Ask the user before designing or changing anything in the hooks.

## Decisions since the 2026-12-24 handoff

- The handoff documents are committed to the branch. The earlier instruction to keep them out of git no longer applies.
- The branch is pushed to `origin/feat/memory`.

## Verified state

- `feat/memory` is `main` at `14eaf25` (v0.3.0) plus four commits: the memory package, its changeset, and the two fixes `8059646` (keep watching a working copy when its release fails) and `7cc9987` (never fail a tool because of a memory problem).
- On 2026-12-24, inside `nix develop`: `pnpm build`, `typecheck`, `test`, `lint`, `release:check`, `deps:check` all passed. The memory package has 122 tests.
- `.agents/plans/` is ignored by `.git/info/exclude`; the handoff files were added with `git add -f`.

## Next steps for whoever picks this up

1. Ask the user about the open hooks question before any design or code change.
2. Ask whether the overlapping-store cleanup risk can stay deferred for a published package.
3. Merge only when the user asks, then release with the changesets workflow; the changeset is a minor bump.
4. For Earl integration, follow "Before Earl can use it" in the 2026-12-24 handoff. Nothing in `../earl` refers to this package yet.
