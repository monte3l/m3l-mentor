# CLAUDE.md

This file provides guidance to Claude Code when working in this repository.

## What this is

**m3l-mentor** — a Claude Code plugin that mentors one learner on
Claude and Claude Code, adapting to their mastery level (see `docs/spec.md`).
It installs at user scope and ships through a plugin manifest, not npm.
Bootstrapped by [m3l-groundwork](https://github.com/monte3l/m3l-groundwork)
and tailored with `/customize` for the plugin kind on Node.

## Tech Stack

TypeScript, `strict: true`, ESM only (`"type": "module"`), compiled with
`tsc` — no bundler by default. Package manager: `pnpm`. Node 22.18+ at run
time (`engines`); `.node-version` pins the version CI and development use, and
`check:node-version` fails a workflow that hardcodes another.

## Commands

Run any task with `pnpm <script>`.

| Script                         | What it does                                                                                                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`               | `tsc -b --force` over the tooling project (src + tests)                                                                                                                                                  |
| `pnpm lint`                    | ESLint over the whole repo                                                                                                                                                                               |
| `pnpm format` / `format:check` | Prettier write / check                                                                                                                                                                                   |
| `pnpm test` / `test:coverage`  | Vitest, with or without the coverage gate                                                                                                                                                                |
| `pnpm knip`                    | Unused-dependency / unused-export hygiene; a `verify` step. `knip.json` ignores `@commitlint/config-conventional` and `@commitlint/types`, which are loaded by a string and a JSDoc type knip cannot see |
| `pnpm check:node-version`      | `.node-version` is authoritative; forbids a hardcoded pin in CI                                                                                                                                          |
| `pnpm verify`                  | Every gate above plus the `harness`/`toolchain` graders, in `verify-steps.mjs` order; CI runs them as five parallel group lanes                                                                          |
| `pnpm prepare`                 | Installs the lefthook git hooks                                                                                                                                                                          |

Run `pnpm verify` before considering any task done — it reproduces CI
locally.

The fast-check property tests in `tools/fuzz/` are not a `verify` step, so the
root needs no install: run `npm ci --ignore-scripts --prefix tools/fuzz`, then
`node --test tools/fuzz/properties.js`, as CI's `Fuzz` lane does. Each run
draws a new seed; `FUZZ_SEED=<seed>` replays a failure and `FUZZ_SCALE=20`
searches deeper. `knip.json` ignores `fast-check`, which only `tools/fuzz/`
installs.

`enabledPlugins` in `.claude/settings.json` lists `claude-plugins-official` plugins
only. The `m3l-*` plugins from the `monte3l` marketplace, this one included, stay out
of it: each contributor who wants one runs `claude plugin install <name>@monte3l --scope local`,
which enables it in the uncommitted `.claude/settings.local.json` for that clone only.

## Git Workflow

**Conventional Commits (required)**, enforced by the `commit-msg` hook
(`tools/lint-commit.mjs`, run after `tools/strip-claude-trailers.mjs` removes
harness-injected `Claude-*` trailers). Add a `Co-Authored-By:` trailer when Claude
authored or substantially assisted a commit — see `.claude/skills/writing-commits/`.

Work in a worktree off a freshly fetched `origin/main`, on a `feat/<slug>` or
`fix/<slug>` branch, never on `main` — `guard-branch-isolation.mjs` blocks `src/**`/`tests/**` writes
while `HEAD` is `main`, and `guard-shared-checkout.mjs` blocks any edit,
`git commit` or new branch in the main checkout itself. Land any `src/`/`tests/` change via PR. Run
`.claude/skills/starting-work/` before beginning change-work if you haven't
already settled the branch and PR decision.

## Architecture & Decisions

There is no library entry point (`package.json` has no `main` or `exports`;
the plugin is not published to npm). Node runs the TypeScript directly:
`hooks/hooks.json` points each hook event at a `src/hooks/entry-*.ts` file,
and the skills call the state CLI, `src/cli/mentor-state.ts`. Shared code
lives in `src/internal/`, which no entry file re-exports; no lint rule
enforces this, so review for it.

## Agent Operating Model

**Hub-and-spoke**: the hub plans and dispatches to spokes, and never writes
`src/`/test code itself — enforced by `.claude/hooks/guard-hub-src-writes.mjs`
and `disallowedTools: Agent` on every spoke. For a piece of work with a clear
contract:

1. `test-author` writes failing tests from the contract (RED phase), and
   confirms they fail for the right reason.
2. `code-implementer` makes them pass with the minimal correct
   implementation, then refactors while green (GREEN phase).
3. Read-only review spokes (`code-reviewer` always; `silent-failure-hunter`
   when the diff has error-handling paths) run in parallel over the diff.
   Must-fix findings route back to `code-implementer`, and the loop repeats
   until clean.

Also shipped: `.claude/agents/Explore.md` (fast read-only search) and
`.claude/agents/type-design-analyzer.md` (read-only type-design review).

Skills, each in `.claude/skills/<name>/`:

- `starting-work` — pre-work gate: picks the branch and whether a PR is needed.
- `customize` — tailors the groundwork baseline, adds a pack, applies a baseline update.
- `working-tracker-items` — takes one `M3L` tracker item from reading to close-out.
- `writing-commits` — drafts a Conventional Commit from the staged diff.
- `creating-prs` — verifies gates, pushes, opens the PR and picks a merge path.
- `triaging-ci` — diagnoses a failed CI run and proposes fixes.
- `finishing-work` — post-merge cleanup: branches, refs, work log.
- `typescript-guidance` / `harness-guidance` — live refresh sweeps (see Freshness).
- `reviewing-dependabot-prs` / `triaging-scan-alerts` / `watching-pr-checks` — gh-CLI GitHub ops.

**The guards raise the bar; they are not a proof.** The hub guard also
screens `Bash`, but only for visible writes into `src/` or `tests/`. Managed
settings or an installed mod can turn the guards off without a trace, nine
guards fail closed (`onFailure: "block"`), and an auto, `acceptEdits` or
`bypassPermissions` session overrides a spoke's `permissionMode`, so the
hooks, not `permissionMode`, bound a spoke. Limits, the deny list, the
`agent_id` rule and how to override a guard deliberately are in
`.claude/rules/guard-limits.md`; dispatch sizing and recovery are in
`.claude/rules/agent-dispatch.md`. Both auto-load when editing
`.claude/skills/**` or `.claude/agents/**`.

## Coding, errors & tests

Path-scoped rules auto-load on matching files:

- `src/**` → `.claude/rules/src.md`
- `**/tests/**`, `**/*.test.ts` → `.claude/rules/tests.md`
- `src/**`, `**/tests/**` → `.claude/rules/refactoring.md` (behavior-preserving changes)
- `.claude/skills/**`, `.claude/agents/**` → `.claude/rules/agent-dispatch.md`, `.claude/rules/guard-limits.md`
- every file (no `paths:`) → `.claude/rules/sandbox-tests.md` (synced from monte3l/.github, change it there)

## Security

Never log secrets, tokens, or caller data. Validate external input at the
public API boundary. `.claude/hooks/guard-secret-writes.mjs` blocks writing
a real secret to disk at edit time, and screens `Bash` commands for a dotenv
write or a token literal; keep it that way rather than relying on
CI to catch it after the fact.

## Definition of Done

`pnpm verify` passes; a public API change carries a Conventional Commit with
the correct semver impact; new/changed exports have TSDoc and tests. If you
touched the harness itself (hooks, agents, skills, rules, `settings.json`),
`pnpm verify`'s `harness` step (`tools/check-harness.mjs`) must stay green: it
fails on broken wiring and only warns on quality.
The `toolchain` step (`tools/check-toolchain.mjs`) runs on every
`pnpm verify`, and must stay green when you touch the TypeScript toolchain
(`tsconfig*.json`, `eslint.config.js`, `vitest.config.ts`,
`tools/lib/verify-steps.mjs`, the toolchain pins in `package.json`) the same way: it fails on wiring `tsc` and ESLint do not catch (a build
project that emits nowhere, a verify step naming a script that does not exist)
and only warns on quality (a missing strict flag, an option TypeScript has
deprecated). Never silence it by deleting the check or lowering a threshold --
fix the config it points at.
Repository scripts live in `tools/`, never in a top-level `bin/`: Claude Code puts a
plugin's `bin/` on the Bash tool's PATH while the plugin is enabled. The repository has
no `bin/`. The org's `signed-range.mjs` lives in `.claude/hooks/lib/`, beside the push
guard that imports it.

## Forbidden Patterns

**Enforced at write time by hooks:** `any` implied by CommonJS constructs
(`require`, `module.exports`, `__dirname`, `__filename`), a relative import
without the `.ts` extension, a hand-edit to `dist/` or `coverage/`, a
write to `src/`/`tests/` while on `main`, a real secret written to disk,
a `git commit` without a DCO sign-off (`-s`, `require-signoff.sh`), an
unsigned `git push` when `commit.gpgsign` is on, and a `run_in_background`
Bash call stacked with a shell-level detach construct.

**No automated guard — need conscious care:** no `any` in the public API;
never swallow an error silently; no top-level side effects; never
`git push --force`.

## Freshness

This baseline is frozen at the moment `m3l-groundwork` last emitted it. Run
`/customize`'s guidance pass — or `.claude/skills/typescript-guidance/` /
`.claude/skills/harness-guidance/` directly in refresh mode — periodically
to sweep the toolchain and harness against current upstream guidance; its
`gaps` mode recommends tooling the project doesn't have yet. See
`docs/research/typescript-refresh.md` and `docs/research/harness-refresh.md`
for the living trackers.
