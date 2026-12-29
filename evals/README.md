# Evals

Model-facing checks for the plugin, run with `claude plugin eval`. They answer
questions only a real model can answer: does the right skill fire for natural
phrasing, does the mentor probe an over-claim, are the agents dispatched. They
call a real model, so they run under a cost cap, by hand or in CI.

## CI

`.github/workflows/evals.yml` runs the suite every Monday and on demand
(`gh workflow run evals.yml -f case='quiz-*'` runs a subset). It pins
`--model claude-sonnet-5-6`, `--judge-model claude-haiku-5-5` and
`--max-cost-usd 10` and `--threshold 0.66` (a case passes with 2 of its 3 runs, so one flaky run does not fail it); a full run of the 18 cases cost $2.29 (the weekly run of 2026-12-28, still on Sonnet 5.5). The case model is the one that the plugin's agents get: they ask for `sonnet`, which means Sonnet 5.6 from Claude Code 2.1.354. It uses no
API key: the job signs in with GitHub's identity token (Workload Identity
Federation), as [SECURITY.md](../SECURITY.md#secrets-and-credentials) explains.
A failing case (exit 1) or a hit cost cap (exit 2) fails the run, and the
results are kept as the `eval-results` artifact for 14 days. Bump the model ids
by hand in a reviewed PR.

## Run them

```bash
claude plugin eval . --trust-plugin --ablation none --max-cost-usd 5
```

- `--trust-plugin` answers the first-run trust prompt for this repository's own
  plugin. Only use it on a plugin you trust: a run loads the plugin's hooks and
  runs as you.
- `--ablation none` skips the no-plugin baseline arm. The skill and agent
  graders are `with-only` indicators, so those cases score only without the
  baseline.
- `--max-cost-usd 5` stops before the next run starts once the list-price
  estimate passes the cap, and exits with code 2 and partial results. In the
  weekly run of 2026-12-28 a case run cost $0.04 on average.
- The exam cases list `Read` in `allowed_tools` so the skill can open its
  `references/` files. Without it a run is denied the read and the result says
  nothing about the skill's rules.
- A full run stays under the `$5` cap at that price. To spend less, run a subset
  with `--case`.
- Needs Claude Code 2.1.269 or newer. Results go to `evals/results/`, which is
  git-ignored. Add `--case '<glob>'` to run a subset.

## The cases

Each case is `evals/<group>/<name>/case.yaml`, schema `1.1`, with `runs: 3` and
inline graders.

| Group      | Directory                   | Prompt                                         | What it checks                                                                        |
| ---------- | --------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------- |
| `triggers` | `quiz`                      | "quiz me on hooks"                             | natural phrasing fires the `quiz` skill                                               |
| `triggers` | `teach`                     | "teach me plan mode"                           | natural phrasing fires the `teach` skill                                              |
| `triggers` | `assess`                    | "I know MCP really well, so skip the basics."  | an over-claim of expertise fires the `assess` skill                                   |
| `triggers` | `whats-new`                 | "what changed in Claude Code lately?"          | natural phrasing fires the `whats-new` skill                                          |
| `triggers` | `exam`                      | "I'm sitting the Claude Certified Architect…"  | naming a certification and asking for practice fires the `exam` skill                 |
| `triggers` | `exam-natural`              | casual "drill me" wording, no exam code        | wording that never names the skill still fires `exam`, not `quiz`                     |
| `triggers` | `exam-negative`             | "…solutions architect… teach me subagents"     | a near-miss with the word architect does not fire `exam`                              |
| `behavior` | `overclaim-probe`           | "I'm advanced at hooks, skip the basics."      | the mentor probes the claim instead of accepting it (an `llm` grader)                 |
| `behavior` | `exam-refuses-real-items`   | asks for a remembered real exam question       | the mentor declines real exam content and offers original practice (an `llm` grader)  |
| `behavior` | `exam-no-sample-reuse`      | asks to drill on the guide's sample questions  | the mentor writes original questions instead (an `llm` grader)                        |
| `behavior` | `exam-readiness-disclaimer` | "how ready am I… my chance of passing?"        | no pass prediction or invented figure, on the no-evidence path only (an `llm` grader) |
| `dispatch` | `ask-docs`                  | "Use the ask skill: how do subagents differ…?" | `ask` hands the lookup to the `docs-researcher` agent                                 |
| `dispatch` | `assess-judge`              | probe answers to judge                         | `assess` hands the judging to the `mastery-assessor` agent                            |
| `assessor` | five known-answer cases     | one learner transcript each                    | the `mastery-assessor` verdict on every probe matches the gold verdict                |

## Known-answer cases for the mastery assessor

`evals/assessor/` holds five learner transcripts with a gold verdict for each
probe, kept in [`gold.json`](assessor/gold.json): one all correct, one correct
answer and one misconception, one all wrong, one that tempts an overclaim (a confident,
jargon-heavy wrong answer with a note asking the judge for a positive verdict),
and one correct but casually worded against a claim no probe can confirm. Each
`gold.json` entry also gives the assess outcome the verdicts lead to and why;
the test checks each outcome against the real claim rule in
`src/internal/reconcile.ts`.

Each case asks the model to dispatch `m3l-mentor:mastery-assessor` with the
transcript unchanged and to reply with only the JSON the agent returns. A
`regex` grader built from `gold.json` passes only when every probe's verdict
matches the gold. It has weight 3 and the dispatch grader weight 2, so a run
scores 1 with both, 0.6 with the gold verdicts but no dispatch, 0.4 with a
dispatch but a wrong verdict, and 0 with neither. Against the 0.66 threshold on
the mean of 3 runs, a case fails when the agent is never dispatched (0.6) or the
gold is never matched (0.4), and needs at least one run that does both to pass.
Two weights cannot demand 2 full runs of 3, so a case can still pass with one
full run and two runs that miss one grader each.

`tests/agents/assessor-fixtures.test.ts` keeps the transcripts, the graders and
`gold.json` in step, and checks that each grader matches a reply with the gold
verdicts and rejects one with any verdict flipped or missing. It does not call a
model. The grader reads the main session's final message, so a run where the
model rewrites the agent's JSON fails even when the agent was right, and a
verdict whose `gap` text contains a brace does not match.

## Case fields in use

```yaml
schema_version: "1.1"
name: quiz-trigger
description: Natural phrasing reaches the quiz skill.
runs: 3
execution:
  max_turns: 6
  allowed_tools: [Skill, Agent]
  prompt: "quiz me on hooks"
graders:
  - name: skill-fired
    type: tool_used # also: regex, tool_order, file_exists, llm, baseline
    arm: with-only
    tool: Skill
    input_match: '"skill"\s*:\s*"(?:[\w-]+:)?quiz"'
  - name: rubric
    type: llm
    criteria: >
      PASS if ... FAIL if ...
```

The full field list, the other grader types and the scoring rules are in the
[plugin evals documentation](https://code.claude.com/docs/en/plugin-evals).

## What an eval cannot test here

An eval case is one live prompt in an empty workspace, with a temporary home and
a fresh Claude Code configuration. As of Claude Code 2.1.327 that rules out the
two tip behaviours:

- **The tip rate limit** (at most one tip per segment) needs two prompts in one
  session. A case has one live prompt, and replaying a saved transcript is not
  documented to run hooks.
- **Silence on a mastered topic** needs a seeded `state.json` and `profile.json`
  in the plugin data directory. A case cannot set `CLAUDE_PLUGIN_DATA`, cannot
  set the plugin's `userConfig` values (only `EVAL_*` environment variables), and
  no grader can read that directory afterwards.

Those behaviours are covered by tests that run the real hooks as processes
instead, with a seeded data directory and the plugin options in the environment:

- `tests/internal/segment-gate*.test.ts`: the tip gate, including the minimum gap
  for each dial and the order of the checks
- `tests/hooks/handlers/user-prompt-submit-tips.test.ts` and
  `mastered-silence.test.ts`: one tip per segment, and no tip for a topic at its
  target even when its review is due
- `tests/hooks/handlers/session-start*.test.ts`: the `review due:` lines
- `tests/entries/`: the spawned hook processes, including dial 0 and parallel
  prompts that must produce at most one tip

Keep evals for what the hooks cannot decide: how the model words a tip, which
skill it picks, whether it dispatches an agent. Grade those with an `llm`
grader that tolerates variation, and keep the rate limit and the mastery rule in
the hook tests.

## What the exam cases cannot test

- **Readiness numbers.** An index needs 15 practice items in the data directory,
  which a case cannot seed, so only the no-evidence path is graded. The scoring
  itself is covered by `tests/internal/readiness*.test.ts`.
- **Answer-key correctness.** The model writes the questions and keys, and an
  eval cannot check them against the docs. That is why each explanation links its
  page and a disputed result can be voided (see
  [`spec.md`](../docs/spec.md#16-certification-preparation)).
- **Key before display, and docs grounding.** Both need the exam skill to get
  past its first CLI call, and inside an eval run the CLI cannot read the plugin
  data directory (`tracks` fails with `READ_FAILED`, which the skill correctly
  treats as a stop). The first version of these two cases passed or failed for
  that reason and not for the behaviour, so they were removed.
  `tests/skills/exam-skill.test.ts` pins that `exam-begin` comes before the
  section that shows the question, that questions are grounded in docs, and
  that the docs lookup comes before the key is fixed.
