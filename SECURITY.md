# Security Policy

## Reporting a vulnerability

Use GitHub's [private vulnerability reporting](https://github.com/monte3l/m3l-mentor/security/advisories/new):
open the repository's **Security** tab, then **Report a vulnerability**.

> [!IMPORTANT]
> Do not open a public issue for a suspected vulnerability.

Include the affected version, reproduction steps, and the impact you think it
has.

## Supported versions

| Version                                                    | Supported |
| ---------------------------------------------------------- | --------- |
| Latest release                                             | Yes       |
| Latest commit on `main`                                    | Yes       |
| Last `0.x` release, for 90 days after `1.0.0` is published | Yes       |
| Anything else                                              | No        |

This is a small-team project. Only the latest release and the latest commit on
`main` get a fix, apart from the 90-day window for the last `0.x` release below.

### Scope and duration of support

Support has no fixed length. Each release is supported until the next release is
published, and from then on it gets no security update. A fix ships as a new
release on the current line, never as a backport. When `1.0.0` is published, the
last `0.x` release (`0.3.0` unless another `0.x` release comes first) is
supported for 90 days after that date, and the `1.0.0` release notes state the
end date. Someone on an unsupported version should update to the latest release.

## Response process

This is the coordinated disclosure policy. The security contact is the
maintainer, reached through the advisory form above.

| Step                                                              | Target                                                                                                                          |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Acknowledge the report                                            | Within 7 days                                                                                                                   |
| Confirm or reject it, and say how severe it is                    | Within 14 days of the acknowledgment                                                                                            |
| Ship a fix for a confirmed medium, high or critical vulnerability | Within 60 days of confirmation                                                                                                  |
| Publish a GitHub security advisory                                | When the fix is released, or after 90 days from the report if the reporter and the maintainer agree there is no fix to wait for |

Please keep the report private until the advisory is published. These are
targets for a small maintainer team, not a service-level agreement. If a target
slips, the maintainer says so in the advisory thread and gives a new date.

## Credit

The advisory credits the reporter by the name or handle they choose, unless they
ask not to be named.

## Published vulnerability data

Every confirmed vulnerability gets a GitHub security advisory, with a CVE
requested when it qualifies. The advisories for this repository are listed under
its Security tab. None has been published so far.

A published vulnerability in a component the plugin does not ship or use is
recorded as not affected in an [OpenVEX](https://openvex.dev) document,
[`docs/m3l-mentor.openvex.json`](docs/m3l-mentor.openvex.json),
with the reason. It holds no statement today. The one it held, for
GHSA-fc5q-39xc-vjpf in `picomatch`, was removed after GitHub withdrew that
advisory on 2026-11-18.

## Dependency and code-scanning findings

| Tool                                        | What it checks                                                                                                                            | Threshold                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependency Review (`dependency-review.yml`) | Dependencies a pull request adds or changes: known vulnerabilities and licenses                                                           | Fails the pull request on a `high` or `critical` vulnerability, or a license outside the allow list                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Dependabot                                  | Pinned Actions, and the lockfiles of `tools/ci/` and `tools/fuzz/`                                                                        | A bump arrives as a pull request, after a cooldown for the tool lockfiles. The auto-merge App approves a patch or minor bump, except one to a [sensitive tool or folder](https://github.com/monte3l/.github/blob/main/blueprint/README.md#dependabot-auto-merge), such as Claude Code in `tools/ci/`. An owner approves that one, and every major one. The root development packages are not Dependabot-managed: `pnpm audit` (`security-audit.yml`, daily) and Dependency Review cover them. A security advisory Dependabot cannot resolve is fixed by an override |
| CodeQL (default setup, extended suite)      | Static analysis of the JavaScript, the TypeScript and the workflows, on every push to `main`, every pull request and weekly               | Not a required status check: the code-scanning rule of the `main` ruleset blocks a merge on a new alert of error severity or of high or critical security severity. GitHub [does not apply that rule](https://docs.github.com/en/code-security/concepts/code-scanning/merge-protection#exceptions-and-limitations) to a merge queue group, or to a Dependabot pull request that default setup analyzes                                                                                                                                                              |
| zizmor and actionlint                       | The workflows                                                                                                                             | Fail their own `actionlint` and `zizmor` checks (`workflow-lint.yml`), which run only when a workflow changes and which the `main` ruleset does not require                                                                                                                                                                                                                                                                                                                                                                                                         |
| fast-check property tests (`tools/fuzz/`)   | Generated and mutated input to the hook stdin parsing, the data file loaders and the export bundle import, on every pull request and push | A failing property fails the `Fuzz` lane, and so the required `verify` check. Each run draws a new seed, so a pull request can turn red on a newly found input; the failure prints the seed, and `FUZZ_SEED` replays it. A bug it finds is fixed with an example test in `tests/`                                                                                                                                                                                                                                                                                   |

**Remediation thresholds.** A `critical` or `high` finding in a dependency or in
the code is fixed before the change that introduced it merges, or before the next
release if it was already on `main`. A `medium` finding is fixed within 60 days.
A `low` finding is fixed or dismissed with a recorded reason within 90 days. A
license violation is fixed before merge, with no exception.

**Before a release.** No release is cut with an open `critical` or `high`
finding. A dismissed finding names its reason in the alert, and the accepted ones
are listed below.

## Secrets and credentials

The plugin's hooks and CLI store no credential and make no network call. The
`docs-researcher` agent reads pages on `code.claude.com` through Claude Code's
web fetch tool. These are the credentials the repository's automation uses.

| Secret                                                   | Scope                                                                                                                                                                               | Reaches                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RELEASE_APP_CLIENT_ID`, `RELEASE_APP_PRIVATE_KEY`       | Secrets of the `release` environment, limited to `main`, read by the token jobs of `release.yml`                                                                                    | A GitHub App, installed in every organization repository, that opens the release pull request, creates the tag and publishes the release. Its tokens last an hour and are limited to one repository each: this one, with `contents: write` and `workflows: write`, plus `pull-requests: write` for the release pull request, and `m3l-plugins`, with `contents: write`, to tell the catalog about the release |
| `JANITOR_APP_CLIENT_ID`, `JANITOR_APP_PRIVATE_KEY`       | Secrets of the `env-janitor` environment, limited to `main`, read by `environments.yml`                                                                                             | A GitHub App that deletes stale deployment environments. Its token is limited to this repository with `administration: write` and `deployments: write`, and lasts an hour                                                                                                                                                                                                                                     |
| `DEPENDABOT_APP_CLIENT_ID`, `DEPENDABOT_APP_PRIVATE_KEY` | Organization Dependabot secrets, which only a run that Dependabot starts can read. `dependabot-automerge.yml` passes them to the shared `dependabot-merge.yml` in `monte3l/.github` | A GitHub App that approves a patch or minor Dependabot update, except one to a sensitive tool or folder, and turns on auto-merge. The token it mints is limited to this repository with `contents: write`, `pull-requests: write` and `workflows: write`, and lasts an hour                                                                                                                                   |
| `SLACK_ALERTS_WEBHOOK_URL`                               | Secret of the `slack-alerts` environment, limited to `main`, read by `failure-notice.yml`                                                                                           | An incoming webhook that posts one line to a Slack channel when a workflow run on `main` fails or times out. It reads nothing                                                                                                                                                                                                                                                                                 |
| `GITHUB_TOKEN`                                           | Created for each job, with the `permissions:` the workflow or job sets                                                                                                              | Read-only, except in the jobs listed below                                                                                                                                                                                                                                                                                                                                                                    |

These are all the jobs whose `GITHUB_TOKEN` can write:

| Job                                          | Write permission                       | Why                                                           |
| -------------------------------------------- | -------------------------------------- | ------------------------------------------------------------- |
| `assets` in `release.yml`                    | `contents`, `id-token`, `attestations` | Attests the tarball and attaches it to the draft release      |
| `finalize` in `release.yml`                  | `contents`                             | Finds the draft release. The release App's token publishes it |
| `cancel` in `release-queue.yml`              | `actions`                              | Cancels an older release run that still waits for approval    |
| `label` in `labeler.yml`                     | `pull-requests`                        | Sets labels                                                   |
| `osv-pr` and `osv-full` in `osv-scanner.yml` | `security-events`                      | Upload the scan results                                       |
| `analysis` in `scorecard.yml`                | `security-events`, `id-token`          | Uploads the results and publishes them                        |
| `audit` in `security-audit.yml`              | `issues`                               | Opens an issue when the daily audit fails                     |
| `evals` in `evals.yml`                       | `id-token`                             | Asks GitHub for the identity token described next             |

**The evals hold no key.** `evals.yml` runs weekly and on demand, never on a
pull request, and signs in to the Claude API with
[Workload Identity Federation](https://platform.claude.com/docs/en/manage-claude/workload-identity-federation).
GitHub gives the job an identity token that lasts about five minutes, and the
API trades it for an access token that lasts about ten. Both are renewed while
the job runs, kept in a temporary folder and deleted when the step ends. The
four IDs the trade needs (`ANTHROPIC_FEDERATION_RULE_ID`,
`ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID` and
`ANTHROPIC_WORKSPACE_ID`) are variables of the `evals` environment. They are
not secrets: what protects the account is the federation rule, which accepts
only this repository, the `evals` environment and `evals.yml` on `main`, and
gives access to one workspace that has its own spend limit. Run by hand, the
evals use whichever credential `claude` resolves on the maintainer's machine.

**Storing.** A credential lives only in GitHub's secret store, or in the
maintainer's password manager. It is never written to a file in the repository,
a workflow log, an issue or a message. Push protection refuses a push that
contains a secret it recognises, and secret scanning reports one already in the
history. `secret-scan.yml` runs Betterleaks, configured in `.betterleaks.toml`,
on every pull request and every push to `main`, and on the full history weekly.
Its `Secret scan` check is required on `main`, so a finding blocks the merge. The
scan needs no secret.

`secret-scan.yml` downloads the Betterleaks release archive and checks it against
a SHA-256 written in the workflow before it unpacks it. Dependabot does not read
that pin, so the version and the digest are moved by hand, together.

**Accessing.** A workflow gets a credential only by name, and never through
`secrets: inherit`: through `env:` or `with:` on the one step that needs it, or
through `secrets:` on the job that calls a shared workflow. One pull request
workflow names a stored secret: `dependabot-automerge.yml` names the Dependabot
App keys, which it uses without checking out code. A pull request from a fork
gets no stored secret. No workflow uses `pull_request_target`.
`failure-notice.yml` is the one `workflow_run`: it has no checkout and no action,
passes event data to its script only through `env:`, and skips a run from a fork.

The `GITHUB_TOKEN` of a pull request workflow is read-only, with two exceptions.
`labeler.yml` holds `pull-requests: write` and checks out no code.
`osv-scanner.yml` holds `security-events: write` to upload its results, and only
scans the files of the pull request.

**Rotating.** Each GitHub App's private key is rotated
at least once a year. The old value is revoked when the new one is in place.
GitHub shows no expiry date for the App keys, so they are rotated by hand.
For the release and janitor Apps that is `bin/env-secrets.sh set NAME` in
`monte3l/.github`, which writes a key to the environment of every repository that
has one. Those two keys were last rotated on
2026-12-01 and are next due on 2027-12-01. An owner stores the Dependabot App's
key in the organization's Dependabot secrets, which that script does not write.
No one can start that workflow by hand, so the next Dependabot pull request
proves the new key, and the old one is deleted after that. The evals have nothing
to rotate.

**If one is exposed.** Revoke it first, then rotate it, check the workflow runs
and the provider's audit log for use, and clean up the history. Publish an
advisory if anything was released or deployed with it. For the evals, archive
the federation rule or the service account in the Claude Console.

## Verifying releases

A release has a git tag named `m3l-mentor--vX.Y.Z`, and the org tags
ruleset stops a tag from being moved or deleted. It also carries a source
tarball (`m3l-mentor-X.Y.Z.tar.gz`) and its Sigstore bundle
(`m3l-mentor-X.Y.Z.tar.gz.sigstore.json`).

**Releases before the rename.** The plugin was called `m3l-claude-mentor` until
`1.2.0`. Those releases keep their tags (`m3l-claude-mentor--vX.Y.Z`) and, from
`0.2.1` on, their tarballs (`m3l-claude-mentor-X.Y.Z.tar.gz`) and bundles. `0.1.0`
and `0.2.0` were published without assets, so only their tags can be checked.

**Integrity and authenticity of the tarball.** Download both assets, then run:

```zsh
gh attestation verify m3l-mentor-X.Y.Z.tar.gz \
  --bundle m3l-mentor-X.Y.Z.tar.gz.sigstore.json \
  -R monte3l/m3l-mentor \
  --signer-workflow monte3l/m3l-mentor/.github/workflows/release.yml
```

A pass means the file is byte-for-byte what the release workflow built from this
repository, and `--signer-workflow` pins the expected identity: that workflow
file in this repository, and nothing else. The commit in the provenance is the
one the workflow run started from, which can differ from the released commit, for
example when a later run picks up a failed release. The release tag names the
commit that was built.

**Use the repository name the release was built under.** The attestation
records the repository and workflow path as they were at build time. For a
release built while the repository was still named `m3l-claude-mentor` (every
release up to `1.2.0`, and any release built before the repository was
renamed), keep the old names in the command:

```zsh
gh attestation verify m3l-claude-mentor-X.Y.Z.tar.gz \
  --bundle m3l-claude-mentor-X.Y.Z.tar.gz.sigstore.json \
  -R monte3l/m3l-claude-mentor \
  --signer-workflow monte3l/m3l-claude-mentor/.github/workflows/release.yml
```

If the new form fails for a release, try this one before concluding the file is
not authentic.

Installing through the catalog does not use the tarball. It clones this
repository over HTTPS at a pinned tag and commit, so the commit it resolves to
is the one the tag points at. The tarball is a signed copy of that same commit,
for anyone who wants to check a release independently.

## Accepted: CI install script

The `Evals` workflow (`evals.yml`) installs `@anthropic-ai/claude-code` with
`npm ci --prefix tools/ci`, and that package runs an install script. The script
cannot be skipped: with `--ignore-scripts` the package installs without its
native binary and `claude --version` fails, so the workflow cannot use it. The
job may ask GitHub for an identity token, and the install step runs without the
two variables that such a request needs. What limits the risk:

- **Exact pin.** `tools/ci/package.json` names one version, no range.
- **Hash-pinned lockfile.** `tools/ci/package-lock.json` records the integrity
  hash of every package, and `npm ci` fails on a mismatch.
- **Read-only permissions.** The workflow starts with `permissions: {}` and the
  job holds `contents: read` and `id-token: write`, which only lets it prove
  its own identity. Checkout does not persist credentials.
- **Environment limited to `main`.** The federation rule accepts only the
  `evals` environment, which only `main` can use, and gives access to a
  workspace with its own spend limit.
- **One-day Dependabot cooldown, then an owner's review.** A new version arrives
  as a pull request, not before a day has passed. Claude Code is a sensitive
  tool, so the auto-merge App approves no update to it: every new version, patch
  and minor ones included, waits for an owner.

**Residual risk.** The installed binary is the program that receives the access
token when it runs the evals, so a malicious release of that package would have
access to that workspace until the token expires, about ten minutes after the
job ends at most. Taking the variables away from the install step is a hurdle
and not a wall, because an install script runs as the same user as the runner.
The controls above make an attack unlikely and bound the damage; they do not
remove the risk.

**Revisit** when Anthropic changes how the package installs, for example by
shipping the binary without an install script. Then switch the step to
`npm ci --ignore-scripts` and remove this section.

## Accepted OpenSSF Scorecard findings

Background, not policy: this explains the Scorecard results for anyone who
looks them up. `scorecard.yml` runs weekly and surfaces its findings as Code
Scanning alerts. The ones below are dismissed as deliberate or time-based, not
defects. Do not "fix" the first one into a standing bypass.

| Check             | Score | Why it stays                                                                                                                                                                                                                                         |
| ----------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Branch-Protection | 8     | The top tier asks for two approvals. The organization has two members, so a PR has one reviewer who is not its author, and requiring two would block every merge unless a standing bypass existed. The `main` ruleset has no bypass actor on purpose |
| Maintained        | 0     | Scorecard scores any repository under 90 days old as 0. This one was created on 2026-11-04, so it resolves itself in early February 2027                                                                                                             |
