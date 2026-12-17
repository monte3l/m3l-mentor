// Guards .github/workflows/release.yml: a release run can wait for approval
// while main moves on, so the `assets` job must build the commit that
// release-please released (never the run's own commit) and prove first that
// it is on main. Reads the workflow text; the switch step's script is run
// for real against a throwaway repository.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";

vi.setConfig({ testTimeout: 15_000 });

const WORKFLOW = readFileSync(
  fileURLToPath(
    new URL("../../.github/workflows/release.yml", import.meta.url),
  ),
  "utf8",
);
const RELEASED = "${{ fromJSON(needs.prepare.outputs.outputs_json).sha }}";
const SWITCH_NAME = "Switch to the released commit, which must be on main";

function job(name: string): string {
  const start = WORKFLOW.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name} exists`).toBeGreaterThanOrEqual(0);
  const rest = WORKFLOW.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[A-Za-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function steps(name: string): string[] {
  return job(name)
    .split(/^ {6}- /m)
    .slice(1);
}

function values(text: string, key: string): string[] {
  const re = new RegExp(`^\\s*${key}:[ \\t]*(.+?)[ \\t]*(?:#.*)?$`, "gm");
  return [...text.matchAll(re)].map((m) => m[1] ?? "");
}

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_")) delete env[key];
  }
  return {
    ...env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CEILING_DIRECTORIES: realpathSync(tmpdir()),
  };
}

const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    [
      "-C",
      cwd,
      "-c",
      "commit.gpgsign=false",
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.com",
      ...args,
    ],
    { encoding: "utf8", env: cleanEnv() },
  ).trim();
}

interface Fixture {
  repo: string;
  first: string;
  tip: string;
  side: string;
}

/** main: first, tip (origin/main = tip); side branches off first, unmerged. */
function makeRepo(): Fixture {
  const repo = mkdtempSync(join(tmpdir(), "release-workflow-"));
  dirs.push(repo);
  git(repo, "init", "-b", "main");
  git(repo, "commit", "--allow-empty", "-m", "first");
  const first = git(repo, "rev-parse", "HEAD");
  git(repo, "commit", "--allow-empty", "-m", "tip");
  const tip = git(repo, "rev-parse", "HEAD");
  git(repo, "update-ref", "refs/remotes/origin/main", tip);
  git(repo, "switch", "-c", "side", first);
  git(repo, "commit", "--allow-empty", "-m", "side");
  const side = git(repo, "rev-parse", "HEAD");
  git(repo, "switch", "main");
  return { repo, first, tip, side };
}

function switchScript(): string {
  const step = steps("assets").find((s) => s.includes(`name: ${SWITCH_NAME}`));
  expect(step, `assets has a step named "${SWITCH_NAME}"`).toBeDefined();
  const marker = "        run: |\n";
  const at = (step ?? "").indexOf(marker);
  expect(at, "the switch step has a `run: |` script").toBeGreaterThanOrEqual(0);
  return (step ?? "").slice(at + marker.length).replace(/^ {10}/gm, "");
}

function runSwitch(fx: Fixture, sha: string) {
  const r = spawnSync("bash", ["-e", "-c", switchScript()], {
    cwd: fx.repo,
    encoding: "utf8",
    env: { ...cleanEnv(), RELEASED_SHA: sha },
  });
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    head: git(fx.repo, "rev-parse", "HEAD"),
  };
}

describe("release.yml builds the released commit", () => {
  test("assets and finalize use only the released sha, never the run's", () => {
    expect(values(job("assets"), "RELEASED_SHA")).toEqual([RELEASED]);
    expect(values(job("finalize"), "built-sha")).toEqual([RELEASED]);
    expect(WORKFLOW).not.toMatch(/github\.sha|GITHUB_SHA/);
    expect(job("assets")).toMatch(/git archive [^]*HEAD/);
  });

  test("assets checks out main in full, once, without credentials", () => {
    const first = steps("assets")[0] ?? "";
    expect(job("assets").match(/uses: actions\/checkout@/g)).toHaveLength(1);
    expect(first).toMatch(/^uses: actions\/checkout@[0-9a-f]{40}\b/);
    expect(values(first, "ref")).toEqual(["main"]);
    expect(values(first, "fetch-depth")).toEqual(["0"]);
    expect(values(first, "persist-credentials")).toEqual(["false"]);
  });

  test("the second step of assets is the switch to the released commit", () => {
    const all = steps("assets");
    const second = all[1] ?? "";
    expect(second).toMatch(new RegExp(`^name: ${SWITCH_NAME}$`, "m"));
    expect(second).not.toMatch(/^\s*if:/m);
    expect(second).not.toMatch(/^\s*continue-on-error:/m);
    expect(all[2] ?? "").toMatch(/^name: Build the source tarball$/m);
  });

  test("both shared workflows are pinned once, to the same commit", () => {
    const pins = (file: string): string[] =>
      [...WORKFLOW.matchAll(new RegExp(`${file}@([0-9a-f]{40})\\b`, "g"))].map(
        (m) => m[1] ?? "",
      );
    const prepare = pins("release-prepare\\.yml");
    const publish = pins("release-publish\\.yml");
    expect(prepare).toHaveLength(1);
    expect(publish).toHaveLength(1);
    expect(prepare[0]).toBe(publish[0]);
  });
});

describe("the switch step's script", () => {
  test.each(["tip", "first"] as const)("accepts %s and checks it out", (k) => {
    const fx = makeRepo();
    const r = runSwitch(fx, fx[k]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.head).toBe(fx[k]);
  });

  test.each([
    ["a commit only on a side branch", (f: Fixture) => f.side],
    ["an unknown full sha", () => "d".repeat(40)],
  ])("refuses %s as not in the history of main", (_label, pick) => {
    const fx = makeRepo();
    const r = runSwitch(fx, pick(fx));
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout).toMatch(/is not in the history of main/);
    expect(r.head).toBe(fx.tip);
  });

  test.each([
    ["an empty value", () => ""],
    ["a branch name", () => "main"],
    ["an abbreviated sha", (f: Fixture) => f.first.slice(0, 7)],
  ])("refuses %s as not a commit", (_label, pick) => {
    const fx = makeRepo();
    const r = runSwitch(fx, pick(fx));
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout).toMatch(/not a commit/);
    expect(r.head).toBe(fx.tip);
  });
});
