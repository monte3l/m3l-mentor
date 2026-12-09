import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const hooksDir = fileURLToPath(
  new URL("../../.claude/hooks/", import.meta.url),
);
const settingsPath = fileURLToPath(
  new URL("../../.claude/settings.json", import.meta.url),
);

interface HookResult {
  readonly status: number | null;
  readonly stderr: string;
}

let sandbox = "";

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "bash-commit-guards-"));
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

/** Run a hook on a Bash payload, the way the settings entry does: `bash` for `.sh`, `node` for `.mjs`. */
function runBashHook(file: string, command: string): HookResult {
  const [bin, args] = file.endsWith(".sh")
    ? ["bash", [join(hooksDir, file)]]
    : [process.execPath, [join(hooksDir, file)]];
  const result = spawnSync(bin, args, {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
    encoding: "utf8",
    timeout: 20_000,
    env: { PATH: process.env["PATH"] ?? "", CLAUDE_PROJECT_DIR: sandbox },
  });
  return { status: result.status, stderr: result.stderr };
}

interface HookEntry {
  readonly command: string;
  readonly onFailure?: string;
}
interface Settings {
  readonly hooks: {
    readonly PreToolUse: readonly {
      matcher: string;
      hooks: readonly HookEntry[];
    }[];
  };
}

function bashHooks(): readonly HookEntry[] {
  const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as Settings;
  return settings.hooks.PreToolUse.filter((g) => g.matcher === "Bash").flatMap(
    (g) => g.hooks,
  );
}

describe("Bash wiring in .claude/settings.json", () => {
  test("require-signoff.sh runs first on Bash and fails closed", () => {
    const first = bashHooks()[0];
    expect(first?.command).toBe(
      'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/require-signoff.sh"',
    );
    expect(first?.onFailure).toBe("block");
  });

  test("guard-secret-writes is registered on Bash and fails closed", () => {
    const entry = bashHooks().find((h) =>
      h.command.includes("guard-secret-writes.mjs"),
    );
    expect(entry?.onFailure).toBe("block");
  });
});

describe("require-signoff.sh", () => {
  test.each([
    'git commit -m "feat: x"',
    "git -C repo commit -m msg",
    'git add . && git commit -m "fix: y"',
    "GIT_AUTHOR_NAME=a git commit --amend --no-edit",
  ])("blocks a commit without a sign-off: %s", (command) => {
    const result = runBashHook("require-signoff.sh", command);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("git commit -s");
  });

  test.each([
    'git commit -s -m "feat: x"',
    'git commit --signoff -m "feat: x"',
    'git commit -sm "feat: x"',
    "git -C repo commit -S -s -m msg",
    "git status",
    'echo "git commit -m without signoff"',
  ])("allows: %s", (command) => {
    const result = runBashHook("require-signoff.sh", command);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });
});

describe("guard-secret-writes on Bash", () => {
  // Assembled at runtime so this file never holds a token-shaped literal.
  const token = ["gh", "p_", "A1b2C3d4".repeat(4), "E5f6"].join("");
  const dotenv = [".", "env"].join("");

  test("blocks a redirect into a dotenv file", () => {
    expect(
      runBashHook("guard-secret-writes.mjs", `echo X=1 > ${dotenv}`).status,
    ).toBe(2);
  });

  test("blocks a token literal written to disk", () => {
    expect(
      runBashHook("guard-secret-writes.mjs", `echo ${token} > notes.txt`)
        .status,
    ).toBe(2);
  });

  test("allows an ordinary command", () => {
    const result = runBashHook("guard-secret-writes.mjs", "ls -la src");
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });
});
