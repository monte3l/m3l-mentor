# CLAUDE.md

**m3l-mentor** is a Claude Code plugin that mentors one learner on Claude and Claude Code, adapting
to their mastery level (`docs/spec.md`). It installs at user scope and ships through a plugin
manifest, not npm. The hooks and the CLI use no runtime package, which is part of why the plugin is
safe to install, so adding one needs the maintainer's agreement first.

## Tech stack

- TypeScript with `strict: true`, ESM only. Nothing is built: Node strips the types and runs
  `src/*.ts` directly, and `tsc` only type-checks.
- The plugin runs on the learner's own Node, 22.18 or newer (`engines`). `.node-version` pins the
  version for development, and CI also runs the two older LTS lines. A workflow never hardcodes a
  version number, because `pnpm check:node-version` fails it.
- pnpm for the repository. `tools/ci/` and `tools/fuzz/` each have an npm lockfile of their own.

## Environment setup

```bash
pnpm install   # dependencies, and the lefthook git hooks through `prepare`
```

`enabledPlugins` in `.claude/settings.json` lists `claude-plugins-official` plugins only. A
contributor who wants an `m3l-*` plugin, this one included, runs
`claude plugin install <name>@monte3l --scope local`, which enables it for that clone only, in the
uncommitted `.claude/settings.local.json`.

## Commands

| Task              | Command                                            | When                                                                    |
| ----------------- | -------------------------------------------------- | ----------------------------------------------------------------------- |
| Full check        | `pnpm verify`                                      | Before a commit. The pre-push hook runs the same steps                  |
| One group         | `node tools/verify.mjs --group lint`               | To repeat one CI lane: `format`, `lint`, `typecheck`, `build` or `test` |
| One test file     | `pnpm exec vitest run tests/internal/lock.test.ts` | While you work                                                          |
| Types             | `pnpm typecheck`                                   | After a change to a `.ts` file, because Vitest does not check types     |
| Coverage gate     | `pnpm test:coverage`                               | After adding a branch: every file needs 80%                             |
| Unused code       | `pnpm knip`                                        | After a change to an export or a dependency                             |
| Docs              | `node tools/check-docs.mjs`                        | After a change to Markdown, a skill name or a plugin option             |
| Harness           | `node tools/check-harness.mjs`                     | After a change to `.claude/`                                            |
| Toolchain         | `node tools/check-toolchain.mjs`                   | After a change to the TypeScript, ESLint or Vitest configuration        |
| Format everything | `pnpm format`                                      | When the format check fails                                             |

The steps of `pnpm verify` and their groups are in `tools/lib/verify-steps.mjs`. CI has two more
lanes that `pnpm verify` leaves out. `Plugin` validates the manifest and needs the network. `Fuzz`
runs the fast-check property tests, which need their own install:

```bash
npm ci --ignore-scripts --prefix tools/fuzz
node --test tools/fuzz/properties.js   # FUZZ_SEED=<seed> replays a failure, FUZZ_SCALE=20 searches deeper
```

## Conventions

- `hooks/hooks.json` points each hook event at a `src/hooks/entry-*.ts` file, and the skills call the
  state CLI, `src/cli/mentor-state.ts`. Those are the only ways in: `package.json` has no `main` or
  `exports`. Shared code lives in `src/internal/`, and no entry file re-exports it. No lint rule
  checks that, so look for it in review.
- A module has no side effects when it is imported. Only an entry file acts, and only when it is the
  process entry point.
- Repository scripts go in `tools/`, never in a top-level `bin/`: Claude Code puts a plugin's `bin/`
  on the Bash tool's PATH while the plugin is enabled. The org's `signed-range.mjs` sits in
  `.claude/hooks/lib/`, beside the push guard that imports it.
- `dist/` and `coverage/` are generated, and `design/source/` is a vendored copy. None of them is
  edited by hand.
- Markdown follows the rules in `design/README.md`: bold and no italics, tables for tabular data.

## Error handling

- The state layer throws `MentorStateError` from `src/internal/errors.ts`, with a `code`. Branch on
  the code, not the class.
- Two places turn an error into output: `runHookCore` in `src/hooks/runtime.ts`, which reports it on
  stderr and lets the session go on, because a hook never blocks the learner, and the CLI, which sets
  the exit code.
- Never swallow an error silently.

## Testing

- Vitest, with tests in `tests/`. Write the test first, from the contract, and see it fail for the
  right reason.
- A new or changed export has TSDoc and a test, and a bug fix has a regression test.
- The rules in `.claude/rules/sandbox-tests.md` apply to every test. Change that file in
  `monte3l/.github`, because the template sync refreshes it from there.

## Git workflow

- Run the `starting-work` skill before change-work, unless the branch and the pull request are
  already settled.
- Work in a worktree off a freshly fetched `origin/main`, on a `feat/<slug>` or `fix/<slug>` branch.
  Hooks block an edit, a commit or a new branch in the main checkout, and a write to `src/` or
  `tests/` while `HEAD` is `main`. A change to either lands through a pull request.
- Conventional Commits, made with `git commit -s` and signed. Add a `Co-Authored-By:` trailer when
  Claude wrote or substantially helped with the commit. The `commit-msg` hook removes the `Claude-*`
  trailers that the harness adds.
- A change to the public contract, defined under "Versioning policy" in the README, carries the
  commit type with the right semver impact, because the release version comes from it.
- Never `git push --force`, because it replaces commits that others may have reviewed.

## Agent Operating Model

The main session is the hub. It plans and dispatches, and it does not write `src/` or test code
itself: `.claude/hooks/guard-hub-src-writes.mjs` blocks that, and every spoke sets
`disallowedTools: Agent`. For a piece of work with a clear contract:

1. `test-author` writes failing tests from the contract and confirms they fail for the right reason.
2. `code-implementer` makes them pass with the smallest correct change, then refactors while green.
3. Read-only reviewers run in parallel over the diff: `code-reviewer` always, and
   `silent-failure-hunter` when the diff handles errors. Must-fix findings go back to
   `code-implementer`, until none is left.

Before the first dispatch, read `.claude/rules/agent-dispatch.md` for how to size one and how to
recover from one that was cut off. The guards raise the bar and are not a proof: managed settings or
an installed mod can turn them off without a trace, and an auto, `acceptEdits` or
`bypassPermissions` session overrides a spoke's `permissionMode`. `.claude/rules/guard-limits.md` has
the limits, and how to override a guard on purpose.

## Security

- Never log a secret, a token or the learner's data.
- Validate input from outside the process where it enters: hook stdin, CLI arguments, the data files
  and an imported bundle.
- `.claude/hooks/guard-secret-writes.mjs` blocks a write of a real secret, and screens `Bash` for a
  dotenv write or a token literal. Keep it that way, because CI catches a secret only after it is
  pushed.

## Definition of done

- `pnpm verify` passes. If a step cannot run, say which one and why.
- The `harness` and `toolchain` steps fail on broken wiring and only warn on quality. Fix the
  configuration they point at. Never delete the check or lower a threshold to pass.

## Gotchas

- `knip.json` ignores `@commitlint/config-conventional` and `@commitlint/types`, because one is
  loaded by a string and the other is a JSDoc type, and `fast-check`, because only `tools/fuzz/`
  installs it. Knip sees none of those uses.
- In Claude Code's sandbox on Linux, read-only placeholder files such as `.mcp.json` and
  `.claude/settings.local.json` appear while a command runs. The format and harness steps can fail on
  them. Stage files by name, never with `git add -A`.
- `pnpm install` can end with a `lefthook install` error in the sandbox, because `.git/hooks` is
  read-only there. The packages are installed by then.
- `guard-secret-writes.mjs` can refuse a chained command whose quotes it cannot parse, even one that
  only reads. Split it into shorter commands.

## Freshness

The harness and the toolchain files come from
[m3l-groundwork](https://github.com/monte3l/m3l-groundwork) and stay as it last wrote them until
someone updates them. Run `/customize update` for a newer baseline, and the `typescript-guidance` and
`harness-guidance` skills in refresh mode from time to time. Their findings, and the date each was
last verified, are in `docs/research/`.
