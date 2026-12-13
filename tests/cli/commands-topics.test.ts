import { readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { parseCatalog } from "../../src/internal/catalog.ts";
import { saveCatalogFile, saveProfile } from "../../src/internal/store.ts";
import { defaultProfile } from "../../src/internal/state-schema.ts";
import {
  DAY,
  NOW,
  SESSION,
  put,
  read,
  run,
  runOk,
  makeSandbox,
  seedEvidence,
  type Sandbox,
} from "./helpers.ts";

let sb: Sandbox;
beforeEach(() => {
  sb = makeSandbox();
});
afterEach(() => {
  sb.cleanup();
});

interface TopicRow {
  id: string;
  title: string;
  type: string;
  targetLevel: string;
  style?: string;
  enabled: boolean;
  ambient: boolean;
  dependencies: string[];
  keywords: string[];
  level: string;
  introduced: boolean;
  muted: boolean;
  lastEvidenceAt: string | null;
  stale: boolean;
}

const topics = async (): Promise<TopicRow[]> =>
  ((await runOk(sb.dir, ["topics"])) as { topics: TopicRow[] }).topics;

function customEntries(): ReturnType<typeof parseCatalog> {
  return parseCatalog([
    {
      id: "my-topic",
      title: "My topic",
      type: "concept",
      dependencies: [],
      keywords: ["mine"],
      targetLevel: "Recalled",
      enabled: true,
      style: "reference",
    },
  ]);
}

describe("topics", () => {
  test("lists the bundled catalog in order with Unseen defaults", async () => {
    expect(await runOk(sb.dir, ["topics"])).toEqual({
      topics: [
        {
          id: "context-window",
          title: "The context window",
          type: "concept",
          targetLevel: "Understood",
          enabled: true,
          ambient: true,
          dependencies: [],
          keywords: ["context"],
          level: "Unseen",
          introduced: false,
          muted: false,
          lastEvidenceAt: null,
          stale: false,
        },
        {
          id: "plan-mode",
          title: "Plan mode",
          type: "feature",
          targetLevel: "Applied",
          enabled: true,
          ambient: true,
          dependencies: [],
          keywords: ["plan"],
          level: "Unseen",
          introduced: false,
          muted: false,
          lastEvidenceAt: null,
          stale: false,
        },
      ],
      shadowedCustom: [],
      staleDays: 90,
      evidenceSkipped: 0,
    });
  });

  test("shadowedCustom is always present, empty when nothing collides", async () => {
    const out = (await runOk(sb.dir, ["topics"])) as Record<string, unknown>;
    expect(Object.hasOwn(out, "shadowedCustom")).toBe(true);
    expect(out["shadowedCustom"]).toEqual([]);
  });

  test("omits style when the entry has none", async () => {
    const [first] = await topics();
    expect(first).toBeDefined();
    expect(Object.hasOwn(first as object, "style")).toBe(false);
  });

  test("an absent bundled catalog yields an empty list", async () => {
    expect(await runOk(sb.dir, ["topics"], { bundled: [] })).toEqual({
      topics: [],
      shadowedCustom: [],
      staleDays: 90,
      evidenceSkipped: 0,
    });
  });

  test("joins the stored level and introduced flag", async () => {
    await saveProfile(sb.dir, {
      ...defaultProfile(),
      topics: {
        "plan-mode": {
          introduced: true,
          level: "Applied",
          lastPassAt: null,
          passes: 0,
        },
      },
    });
    const rows = await topics();
    expect(rows.map((r) => [r.id, r.level, r.introduced])).toEqual([
      ["context-window", "Unseen", false],
      ["plan-mode", "Applied", true],
    ]);
  });

  test("reports muted from the state's mutedTopics only", async () => {
    await runOk(sb.dir, ["set-topic-mute", "on", "--topic", "plan-mode"]);
    const rows = await topics();
    expect(rows.map((r) => [r.id, r.muted])).toEqual([
      ["context-window", false],
      ["plan-mode", true],
    ]);
  });

  test("appends custom topics after the bundled ones, with their style", async () => {
    const custom = customEntries();
    if (!custom.ok) throw new Error("fixture invalid");
    await saveCatalogFile(sb.dir, {
      scoring: {},
      user: { overrides: {}, custom: custom.value },
    });
    const rows = await topics();
    expect(rows.map((r) => r.id)).toEqual([
      "context-window",
      "plan-mode",
      "my-topic",
    ]);
    expect(rows[2]).toMatchObject({
      title: "My topic",
      type: "concept",
      targetLevel: "Recalled",
      style: "reference",
      keywords: ["mine"],
      level: "Unseen",
    });
  });

  test("honours overrides: disabled entries stay listed with enabled false", async () => {
    await saveCatalogFile(sb.dir, {
      scoring: {},
      user: {
        overrides: {
          "plan-mode": {
            enabled: false,
            targetLevel: "Fluent",
            style: "socratic",
            keywords: ["alpha", "beta"],
          },
        },
        custom: [],
      },
    });
    const rows = await topics();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: "context-window", enabled: true });
    expect(rows[1]).toMatchObject({
      id: "plan-mode",
      enabled: false,
      targetLevel: "Fluent",
      style: "socratic",
      keywords: ["alpha", "beta"],
    });
  });

  describe("ambient", () => {
    const withAmbient = (extra: Record<string, unknown>): unknown[] => [
      {
        id: "quiet-one",
        title: "Quiet",
        type: "concept",
        dependencies: [],
        keywords: ["quiet"],
        targetLevel: "Recalled",
        enabled: true,
        ...extra,
      },
    ];

    test.each([
      ["absent", {}, true],
      ["explicit true", { ambient: true }, true],
      ["explicit false", { ambient: false }, false],
    ])(
      "a bundled entry with ambient %s -> reports ambient",
      async (_n, extra, want) => {
        const bundled = parseCatalog(withAmbient(extra));
        if (!bundled.ok) throw new Error("fixture invalid");
        const out = (await runOk(sb.dir, ["topics"], {
          bundled: bundled.value,
        })) as { topics: TopicRow[] };
        expect(out.topics).toHaveLength(1);
        expect(out.topics[0]?.ambient).toBe(want);
        expect(Object.hasOwn(out.topics[0] ?? {}, "ambient")).toBe(true);
      },
    );

    test.each([
      ["absent", {}, true],
      ["explicit true", { ambient: true }, true],
      ["explicit false", { ambient: false }, false],
    ])(
      "a custom entry with ambient %s -> reports ambient",
      async (_n, extra, want) => {
        const custom = parseCatalog(withAmbient(extra));
        if (!custom.ok) throw new Error("fixture invalid");
        await saveCatalogFile(sb.dir, {
          scoring: {},
          user: { overrides: {}, custom: custom.value },
        });
        const row = (await topics()).find((r) => r.id === "quiet-one");
        expect(row?.ambient).toBe(want);
      },
    );

    test("a bundled ambient:false entry keeps ambient false when overridden", async () => {
      const bundled = parseCatalog(withAmbient({ ambient: false }));
      if (!bundled.ok) throw new Error("fixture invalid");
      await saveCatalogFile(sb.dir, {
        scoring: {},
        user: {
          overrides: { "quiet-one": { targetLevel: "Fluent", enabled: false } },
          custom: [],
        },
      });
      const out = (await runOk(sb.dir, ["topics"], {
        bundled: bundled.value,
      })) as { topics: TopicRow[] };
      expect(out.topics[0]).toMatchObject({
        id: "quiet-one",
        targetLevel: "Fluent",
        enabled: false,
        ambient: false,
      });
    });
  });

  test("does not modify catalog.json", async () => {
    const text = '{"overrides":{},"custom":[]}';
    put(sb.dir, "catalog.json", text);
    await runOk(sb.dir, ["topics"]);
    expect(read(sb.dir, "catalog.json")).toBe(text);
  });

  test.each([
    ["a positional", ["topics", "x"]],
    ["a flag", ["topics", "--topic", "plan-mode"]],
    ["a boolean-looking flag", ["topics", "--all"]],
  ])("%s -> exit 2 with a fixed usage line", async (_name, argv) => {
    const result = await run(sb.dir, argv);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(
      /^usage: mentor-state topics \[--stale-days <n>\]\n$/,
    );
  });

  test("a catalog.json that does not merge exits 1 with VALIDATION_FAILED", async () => {
    await saveCatalogFile(sb.dir, {
      scoring: {},
      user: { overrides: { "no-such-topic": { enabled: false } }, custom: [] },
    });
    const result = await run(sb.dir, ["topics"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/^VALIDATION_FAILED: /);
    expect(result.stderr).not.toContain("no-such-topic");
  });

  test("a corrupt catalog.json exits 1 and does not echo its content", async () => {
    put(sb.dir, "catalog.json", "{ SECRET-xyzzy");
    const result = await run(sb.dir, ["topics"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain("SECRET-xyzzy");
  });
});

// NOW is day 100 (1970-04-11T00:00:00Z); evidence is seeded with explicit
// `at` values relative to it, so no wall clock is involved.
describe("topics staleness", () => {
  const MS_90 = 90 * DAY;
  const rowOf = async (
    id: string,
    argv: readonly string[] = ["topics"],
  ): Promise<TopicRow | undefined> =>
    ((await runOk(sb.dir, argv)) as { topics: TopicRow[] }).topics.find(
      (r) => r.id === id,
    );
  const seed = (topic: string, at: number): Promise<void> =>
    seedEvidence(sb.dir, topic, "quiz", "positive", 1, at);
  const profileWith = async (
    topic: string,
    extra: Record<string, unknown> = {},
  ): Promise<void> => {
    await saveProfile(sb.dir, {
      ...defaultProfile(),
      topics: {
        [topic]: {
          introduced: true,
          level: "Applied",
          lastPassAt: null,
          passes: 0,
          ...extra,
        },
      },
    });
  };
  const resetFields = (resetAt: number): Record<string, unknown> => ({
    resetAt,
    resetFrom: {
      level: "Applied",
      passes: 0,
      lastPassAt: null,
      introduced: true,
    },
  });
  const line = (topic: string, at: number): string =>
    JSON.stringify({
      channel: "observed",
      topic,
      result: "positive",
      at,
      session: SESSION,
    });

  test("staleDays defaults to 90 and echoes an explicit value", async () => {
    const dflt = (await runOk(sb.dir, ["topics"])) as { staleDays: number };
    expect(dflt.staleDays).toBe(90);
    const explicit = (await runOk(sb.dir, [
      "topics",
      "--stale-days",
      "30",
    ])) as { staleDays: number };
    expect(explicit.staleDays).toBe(30);
  });

  test.each([
    ["1", 1],
    ["30", 30],
    ["3650", 3650],
    ["90.0", 90],
    ["7.00", 7],
    ["3650.0", 3650],
  ])("accepts --stale-days %s as %i", async (v, want) => {
    const out = (await runOk(sb.dir, ["topics", "--stale-days", v])) as {
      staleDays: number;
    };
    expect(out.staleDays).toBe(want);
  });

  test("a topic with no evidence has null lastEvidenceAt and is never stale", async () => {
    expect(await rowOf("plan-mode")).toMatchObject({
      lastEvidenceAt: null,
      stale: false,
    });
  });

  test("lastEvidenceAt is the newest event's UTC date regardless of file order", async () => {
    await seed("plan-mode", NOW - DAY);
    await seed("plan-mode", NOW - 10 * DAY);
    expect((await rowOf("plan-mode"))?.lastEvidenceAt).toBe("1970-04-10");
  });

  test("lastEvidenceAt uses the UTC calendar day at its edges", async () => {
    const day90 = 90 * DAY; // 1970-04-01T00:00:00Z
    await seed("plan-mode", day90 - 1);
    await seed("context-window", day90);
    expect((await rowOf("plan-mode"))?.lastEvidenceAt).toBe("1970-03-31");
    expect((await rowOf("context-window"))?.lastEvidenceAt).toBe("1970-04-01");
  });

  test("evidence for another topic does not count", async () => {
    await seed("context-window", NOW);
    expect(await rowOf("plan-mode")).toMatchObject({
      lastEvidenceAt: null,
      stale: false,
    });
  });

  test("exactly staleDays old is not stale; one millisecond older is", async () => {
    await seed("plan-mode", NOW - MS_90);
    await seed("context-window", NOW - MS_90 - 1);
    expect((await rowOf("plan-mode"))?.stale).toBe(false);
    expect((await rowOf("context-window"))?.stale).toBe(true);
  });

  test("an event in the future is not stale but still dates the topic", async () => {
    await seed("plan-mode", NOW + 5 * DAY);
    expect(await rowOf("plan-mode")).toMatchObject({
      lastEvidenceAt: "1970-04-16",
      stale: false,
    });
  });

  test("one recent event keeps a topic fresh despite older ones", async () => {
    await seed("plan-mode", NOW - 95 * DAY);
    await seed("plan-mode", NOW - DAY);
    expect((await rowOf("plan-mode"))?.stale).toBe(false);
  });

  test("--stale-days moves the threshold", async () => {
    await seed("plan-mode", NOW - 8 * DAY);
    await seed("context-window", NOW - 7 * DAY);
    const argv = ["topics", "--stale-days", "7"];
    expect((await rowOf("plan-mode", argv))?.stale).toBe(true);
    expect((await rowOf("context-window", argv))?.stale).toBe(false);
    expect((await rowOf("plan-mode"))?.stale).toBe(false);
  });

  test("evidence older than the topic's resetAt is ignored", async () => {
    await profileWith("plan-mode", resetFields(NOW - 10 * DAY));
    await seed("plan-mode", NOW - 50 * DAY);
    expect(await rowOf("plan-mode")).toMatchObject({
      lastEvidenceAt: null,
      stale: false,
    });
  });

  test("evidence at resetAt still counts, older evidence does not", async () => {
    const resetAt = NOW - 10 * DAY;
    await profileWith("plan-mode", resetFields(resetAt));
    await seed("plan-mode", NOW - 50 * DAY);
    await seed("plan-mode", resetAt);
    expect((await rowOf("plan-mode"))?.lastEvidenceAt).toBe("1970-04-01");
  });

  test("malformed evidence lines are skipped, not an error", async () => {
    put(
      sb.dir,
      "evidence.jsonl",
      [
        "{ not json",
        line("plan-mode", NOW - 3 * DAY),
        '{"topic":"plan-mode"}',
        "",
      ].join("\n"),
    );
    const out = (await runOk(sb.dir, ["topics"])) as {
      topics: TopicRow[];
      evidenceSkipped: number;
    };
    expect(out.topics.find((r) => r.id === "plan-mode")?.lastEvidenceAt).toBe(
      "1970-04-08",
    );
    expect(out.evidenceSkipped).toBe(2);
  });

  test("an event beyond the Date range is ignored and the listing still succeeds", async () => {
    put(
      sb.dir,
      "evidence.jsonl",
      [line("plan-mode", 1e16), line("context-window", NOW - 3 * DAY), ""].join(
        "\n",
      ),
    );
    const out = (await runOk(sb.dir, ["topics"])) as {
      topics: TopicRow[];
      evidenceSkipped: number;
    };
    const byId = (id: string): TopicRow | undefined =>
      out.topics.find((r) => r.id === id);
    expect(byId("plan-mode")).toMatchObject({
      lastEvidenceAt: null,
      stale: false,
    });
    expect(byId("context-window")?.lastEvidenceAt).toBe("1970-04-08");
    expect(out.evidenceSkipped).toBe(1);
  });

  test("year 9999 end dates to 9999-12-31; year 10000 is ignored and counted", async () => {
    put(
      sb.dir,
      "evidence.jsonl",
      [
        line("plan-mode", 253_402_300_799_999),
        line("context-window", 253_402_300_800_000),
        "",
      ].join("\n"),
    );
    const out = (await runOk(sb.dir, ["topics"])) as {
      topics: TopicRow[];
      evidenceSkipped: number;
    };
    const dates = out.topics.map((r) => r.lastEvidenceAt);
    expect(dates).toEqual([null, "9999-12-31"]);
    expect(dates[1]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(out.evidenceSkipped).toBe(1);
  });

  test("never changes a level or writes: profile.json bytes and the data dir are unchanged", async () => {
    await profileWith("plan-mode");
    await seed("plan-mode", NOW - 95 * DAY);
    const before = read(sb.dir, "profile.json");
    const files = readdirSync(sb.dir).sort();
    const row = await rowOf("plan-mode", ["topics", "--stale-days", "1"]);
    expect(row).toMatchObject({ stale: true, level: "Applied" });
    expect(read(sb.dir, "profile.json")).toBe(before);
    expect(readdirSync(sb.dir).sort()).toEqual(files);
  });

  test.each([
    "0",
    "3651",
    "90.5",
    "90.",
    ".5",
    "0.0",
    "3651.0",
    "-1",
    "+5",
    "",
    " 5",
    "5 ",
    "abc",
    "1e2",
    "${user_config.staleDays}",
  ])("--stale-days %j -> exit 2, empty stdout, nothing written", async (v) => {
    await profileWith("plan-mode");
    const before = read(sb.dir, "profile.json");
    const files = readdirSync(sb.dir).sort();
    const result = await run(sb.dir, ["topics", "--stale-days", v]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(read(sb.dir, "profile.json")).toBe(before);
    expect(readdirSync(sb.dir).sort()).toEqual(files);
  });

  test("--stale-days without a value -> exit 2", async () => {
    const result = await run(sb.dir, ["topics", "--stale-days"]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
  });
});
