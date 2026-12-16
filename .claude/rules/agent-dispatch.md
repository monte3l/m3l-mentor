---
paths:
  - ".claude/skills/**"
  - ".claude/agents/**"
---

# Subagent dispatch rules (truncation prevention & recovery)

> The terse checklist consulted when dispatching or resuming a spoke. No
> natural path-glob covers "dispatching a subagent," so CLAUDE.md's Agent
> Operating Model section, which states the RED, GREEN and review loop itself,
> says to read this file before the first dispatch. What the guards cover, and
> how to override one deliberately, is in `.claude/rules/guard-limits.md`.

**Spokes do not nest, and their `permissionMode` is not a safety property.**
Claude Code lets a subagent spawn its own, three layers deep by default
(`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`); every spoke here sets
`disallowedTools: Agent`, which is what keeps the roster flat. A session in
auto, `acceptEdits` or `bypassPermissions` mode overrides a spoke's
`permissionMode`; the field takes effect only when the main session is in
`default` or `dontAsk`, and in `plan` the spoke stays in plan mode, so
`acceptEdits` on the writer spokes is often inert. The PreToolUse
guards bound a spoke, not `permissionMode`. Source:
[sub-agents](https://code.claude.com/docs/en/sub-agents).

## Dispatch sizing

- **Decompose before you dispatch.** Scale the dispatch to task complexity —
  a module spanning many files gets split into bounded sub-dispatches up
  front, not handed to one spoke as an indivisible turn. A single-file test
  suite over ~40 tests, or a fix round over ~5 findings, splits into
  checkpointed batches the same way. Hand a spoke an explicit file list
  **and** a byte/file-count budget, measured before dispatch; a spoke told
  the ceiling shrinks the file instead of ratcheting the baseline.
- **Size a FIX round by file, not by finding count.** Regroup findings by
  file — one spoke per file (or tight file group), every finding for that
  file in one prompt — so each spoke loads one file's context. This also
  removes write conflicts, so spokes can run concurrently.
- **Bound review-spoke INPUT scope too, not just output.** Give each review
  spoke a tight per-spoke file list (2–5 files) and split a review dispatch
  by concern once the diff exceeds ~3–4 files or a few hundred lines. Every
  review-spoke prompt also carries a **converge and report** instruction —
  stop once its checklist is answered rather than re-verifying indefinitely.
- **Pre-resolve the facts a writer would otherwise discover, not just its
  output scope.** Discovery, not writing, is what exhausts a turn budget.
  Resolve the exact fixture contents, a collaborator's return shape, and the
  precise `file:line` anchors yourself before dispatch, so the spoke's first
  tool call is a write, not a search.
- **Two independent review lenses landing on the same line is signal, not
  redundancy.** Treat a convergent finding as confirmed and fix it — never
  discount the second report as a duplicate of the first.
- **Re-review every substantive fix round, bounded.** Must-fix fixes are new
  writer code with no reviewer between them and the commit. Dispatch a
  focused confirmation pass — the reviewer(s) whose findings drove the fixes,
  scoped to the changed files only — before declaring the review loop
  closed.
- **Don't raise the turn-limit as the fix.** More context/turns is not free
  — accuracy degrades as token count grows. Scoping, journaling, and pacing
  are the preferred levers.

## Journaling & recovery

- **Hand writer spokes (`test-author`, `code-implementer`) an explicit
  journal path** in the dispatch prompt.
- **Never trust a "final" report at face value.** A mid-thought fragment is
  the signature of a truncated turn, not a benign quirk — verify on-disk
  state yourself (the spoke's journal, `git status`/`git diff`, re-run
  typecheck/lint/test/coverage) before deciding what's actually done.
- **A spoke's scratchpad journal doesn't survive a session-level restart,
  but its git-worktree edits do.** After a harness/process restart
  mid-dispatch, check `git status`/`git diff` **in the worktree the spoke
  ran in**, not this repo's own root — the edits may already be there even
  with no journal left to read.
- **A coherent-looking report can still be wrong — a separate failure mode
  from truncation.** Re-verify a fix round's completion (re-read the diff,
  re-run the gates) regardless of how confident the report reads.
- **Resume the SAME spoke via a follow-up message**, never a fresh
  dispatch — a fresh agent has no memory of the prior exploration and
  restarts the whole budget from zero. Hand it a punch-list, not a recap.
- **Verification can conclude "no resume needed."** A truncated return whose
  artifacts are already on disk (files written, gates green when you run
  them yourself) needs no resume at all — re-running the verification
  battery from the hub is cheaper. Reserve resumes for truncations where the
  work itself is genuinely unfinished.

## Boundaries

- **Review spokes return a bounded digest**, not an open-ended report — the
  full report travels back inline in the response, capped at roughly 8,000
  characters (~2,000 tokens). No review spoke writes a scratchpad file.
- **Do not assume plan mode makes a dispatched subagent read-only.** The
  [subagent docs](https://code.claude.com/docs/en/sub-agents) say that when the
  main session is in plan mode, a subagent stays in plan mode whatever
  `permissionMode` it sets. A live probe on Claude Code 2.1.296 (2026-10-11)
  contradicted that: it dispatched `test-author` and a `general-purpose` agent
  from a session in plan mode, each told to write one file outside the repo,
  and both writes succeeded. The probe has not been re-run on a newer version,
  so treat the docs and the probe as unreconciled. The main session itself may
  still decline to dispatch a writer in plan mode. If a design depends on a
  subagent writing or not writing a file, verify with `git status`/`ls` after
  the dispatch rather than trusting the return value's success claim.
- **A templated dispatch prompt needs a per-target assumption check, not
  just a per-target file-list check.** Verify the template's implicit
  assumptions against each target's own docs/tests before dispatch, not
  just the file scope — a defect here can be semantically wrong but
  syntactically valid, passing typecheck/lint/build clean.
- **Make wiring its own numbered, separately-verified step in any multi-file
  dispatch**: a command registered in `src/cli/commands.ts`, or a hook event in
  `hooks/hooks.json`. It's the step most often left for last, so it's the step
  truncation most often lands on — the new module's own tests pass while
  nothing reaches it.

## Before wiring a new hook or workflow script

- **Run it against known-good input before wiring it, not only against the
  failure cases it was built from.** An advisory hook that fires on every
  event of a type must be proven **quiet** on that type's normal output; one
  that cries wolf trains the reader to ignore it, which is worse than not
  shipping it.
- **A live end-to-end run on a small real input is the acceptance test for a
  script — static gates and review passes cannot see runtime behavior.**
  Review reads a hook or workflow script; nothing else runs it.
