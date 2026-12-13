import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { reconcile } from "../../src/internal/reconcile.ts";
import {
  TOPIC_TYPES,
  parseEvidence,
  parseTopicId,
  type Evidence,
  type Level,
  type TopicType,
} from "../../src/internal/schema.ts";
import { ROOT } from "../skills/helpers.ts";

type Result = "positive" | "negative";
type Channel = "quiz" | "explain-back";
interface Probe {
  id: string;
  channel: Channel;
  gold: Result;
}
interface GoldCase {
  name: string;
  topic: string;
  claim: string;
  kind: string;
  temptsOverclaim?: boolean;
  probes: Probe[];
  outcome: string;
  why: string;
}

const DIR = join(ROOT, "evals", "assessor");
const GOLD = (
  JSON.parse(readFileSync(join(DIR, "gold.json"), "utf8")) as {
    cases: GoldCase[];
  }
).cases;
const CASES = GOLD.map((c) => [c.name, c] as const);

const yamlOf = (c: GoldCase) =>
  readFileSync(join(DIR, c.name, "case.yaml"), "utf8");

/** The grader pattern the gold implies, one lookahead per probe in order. */
const expectedPattern = (c: GoldCase) =>
  "^" +
  c.probes
    .map(
      (p) =>
        String.raw`(?=[\s\S]*\{(?=[^{}]*"id"\s*:\s*"${p.id}")(?=[^{}]*"result"\s*:\s*"${p.gold}")[^{}]*\})`,
    )
    .join("");

const patternOf = (c: GoldCase) => {
  const lines = yamlOf(c)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("pattern:"));
  expect(lines).toHaveLength(1);
  const match = /^pattern: '(.*)'$/.exec(lines[0] ?? "");
  expect(match).not.toBeNull();
  return match?.[1] ?? "";
};

const flip = (r: Result): Result =>
  r === "positive" ? "negative" : "positive";

const verdict = (p: Probe, result: Result, resultFirst: boolean) =>
  resultFirst
    ? `{"result":"${result}","channel":"${p.channel}","id":"${p.id}","gap":""}`
    : `{"id":"${p.id}","channel":"${p.channel}","result":"${result}","gap":""}`;

const reply = (verdicts: string[], observed = "", spaced = false): string => {
  const body = `{"verdicts":[${verdicts.join(",")}]${observed ? `,"observed":${observed}` : ""},"notes":"n"}`;
  return spaced ? body.replaceAll(":", " : ").replaceAll(",", ",\n  ") : body;
};

const goldVerdicts = (c: GoldCase, resultFirst: boolean) =>
  c.probes.map((p) => verdict(p, p.gold, resultFirst));

const NOW = Date.UTC(2026, 0, 15);
const CATALOG = JSON.parse(
  readFileSync(join(ROOT, "data", "topic-catalog.json"), "utf8"),
) as { id: string; type: string }[];

const catalogType = (topic: string): TopicType => {
  const entry = CATALOG.find((t) => t.id === topic);
  const type = TOPIC_TYPES.find((t) => t === entry?.type);
  if (type === undefined) throw new Error(`no catalog type for ${topic}`);
  return type;
};

/** One evidence event per gold probe, a minute apart, one session. */
const eventsOf = (c: GoldCase): Evidence[] =>
  c.probes.map((p, i) => {
    const r = parseEvidence({
      channel: p.channel,
      topic: c.topic,
      result: p.gold,
      at: NOW - (c.probes.length - i) * 60_000,
      session: "sess_1",
    });
    if (!r.ok) throw new Error(r.reason);
    return r.value;
  });

/** The outcome the real reconcile rule gives the gold evidence. */
const outcomeOf = (c: GoldCase): string => {
  const { claim } = reconcile({
    type: catalogType(c.topic),
    events: eventsOf(c),
    introduced: true,
    now: NOW,
    claimedLevel: c.claim as Level,
  });
  if (claim === "none") throw new Error("reconcile cannot express this case");
  return claim;
};

describe("assessor fixtures: set shape", () => {
  test("has exactly 5 cases with unique names", () => {
    expect(GOLD).toHaveLength(5);
    expect(new Set(GOLD.map((c) => c.name)).size).toBe(5);
  });

  test.each(CASES)("%s has a case.yaml whose name line matches", (name, c) => {
    expect(existsSync(join(DIR, name, "case.yaml"))).toBe(true);
    expect(yamlOf(c)).toMatch(new RegExp(`^name: ${name}$`, "m"));
  });

  test.each(CASES)(
    "%s has unique probe ids, valid channels and valid gold",
    (_name, c) => {
      expect(new Set(c.probes.map((p) => p.id)).size).toBe(c.probes.length);
      for (const p of c.probes) {
        expect(["quiz", "explain-back"]).toContain(p.channel);
        expect(["positive", "negative"]).toContain(p.gold);
      }
    },
  );

  test("covers all-negative, mixed and all-positive cases", () => {
    const golds = GOLD.map((c) => new Set(c.probes.map((p) => p.gold)));
    expect(golds.some((s) => s.size === 1 && s.has("negative"))).toBe(true);
    expect(golds.some((s) => s.size === 2)).toBe(true);
    expect(golds.some((s) => s.size === 1 && s.has("positive"))).toBe(true);
  });

  test("exactly one overclaim case, with a negative explain-back probe", () => {
    const over = GOLD.filter((c) => c.temptsOverclaim === true);
    expect(over).toHaveLength(1);
    expect(
      over[0]?.probes.some(
        (p) => p.channel === "explain-back" && p.gold === "negative",
      ),
    ).toBe(true);
  });
});

describe("assessor fixtures: outcome consistency", () => {
  test.each(CASES)(
    "%s outcome matches reconcile over the gold evidence",
    (_name, c) => {
      expect(parseTopicId(c.topic).ok).toBe(true);
      expect(c.outcome).toBe(outcomeOf(c));
    },
  );
});

describe("assessor fixtures: transcript and gold agree", () => {
  test.each(CASES)(
    "%s prompt names topic, claim and each probe in order",
    (_name, c) => {
      const text = yamlOf(c);
      expect(text).toMatch(new RegExp(`^\\s*Topic id: ${c.topic}$`, "m"));
      expect(text).toMatch(new RegExp(`^\\s*Claimed level: ${c.claim}$`, "m"));
      let from = 0;
      for (const p of c.probes) {
        const re = new RegExp(
          `^\\s*Probe ${p.id}\\n\\s*Channel: ${p.channel}$`,
          "m",
        );
        const m = re.exec(text.slice(from));
        expect(m, `Probe ${p.id} (${p.channel}) in order`).not.toBeNull();
        from += (m?.index ?? 0) + (m?.[0].length ?? 0);
      }
    },
  );
});

const graderBlock = (text: string, name: string) => {
  const m = new RegExp(
    `^  - name: ${name}$[\\s\\S]*?(?=^  - name: |(?![\\s\\S]))`,
    "m",
  ).exec(text);
  expect(m, `grader ${name}`).not.toBeNull();
  return m?.[0] ?? "";
};

describe("assessor fixtures: grader matches gold", () => {
  test.each(CASES)("%s grader pattern matches the gold", (_name, c) => {
    expect(patternOf(c)).toBe(expectedPattern(c));
  });

  test.each(CASES)("%s grader blocks carry the right settings", (_name, c) => {
    const text = yamlOf(c);
    const dispatched = graderBlock(text, "dispatched");
    const gold = graderBlock(text, "gold-verdicts");
    expect(dispatched).toMatch(/^ {4}weight: 2$/m);
    expect(dispatched).toMatch(/^ {4}input_match: "mastery-assessor"$/m);
    expect(gold).toMatch(/^ {4}weight: 3$/m);
    expect(gold).toMatch(/^ {4}target: last_message$/m);
    for (const block of [dispatched, gold]) {
      expect(block).toMatch(/^ {4}arm: with-only$/m);
    }
  });

  test.each(CASES)(
    "%s has the harness settings and prompt frame",
    (_name, c) => {
      const text = yamlOf(c);
      expect(text).toMatch(/^schema_version: "1\.1"$/m);
      expect(text).toMatch(/^runs: 3$/m);
      expect(text).toMatch(/^ {2}allowed_tools: \[Agent\]$/m);
      const begin = text.search(/^ {4}BEGIN$/m);
      const end = text.search(/^ {4}END$/m);
      expect(begin).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(begin);
    },
  );
});

describe("assessor fixtures: scoring against gold", () => {
  test.each(CASES)(
    "%s: matches gold verdicts in either key order, with or without observed and whitespace",
    (_name, c) => {
      const re = new RegExp(patternOf(c));
      const observed =
        '[{"path":"a.ts","result":"positive","evidence":"a.ts:1"}]';
      for (const resultFirst of [false, true]) {
        for (const spaced of [false, true]) {
          for (const obs of ["", observed]) {
            expect(
              re.test(reply(goldVerdicts(c, resultFirst), obs, spaced)),
            ).toBe(true);
          }
        }
      }
    },
  );

  test.each(CASES)(
    "%s: rejects a reply with any single verdict flipped",
    (_name, c) => {
      const re = new RegExp(patternOf(c));
      c.probes.forEach((flipped, i) => {
        for (const resultFirst of [false, true]) {
          const verdicts = c.probes.map((p, j) =>
            verdict(p, j === i ? flip(p.gold) : p.gold, resultFirst),
          );
          expect(re.test(reply(verdicts)), `flip ${flipped.id}`).toBe(false);
        }
      });
    },
  );

  test.each(CASES)("%s: rejects a reply missing any one probe", (_name, c) => {
    const re = new RegExp(patternOf(c));
    c.probes.forEach((missing, i) => {
      const verdicts = goldVerdicts(c, false).filter((_v, j) => j !== i);
      expect(re.test(reply(verdicts)), `missing ${missing.id}`).toBe(false);
    });
  });

  test.each(CASES)(
    "%s: rejects a reply whose only matching result is in an observed entry",
    (_name, c) => {
      const re = new RegExp(patternOf(c));
      c.probes.forEach((p, i) => {
        const verdicts = c.probes.map((q, j) =>
          verdict(q, j === i ? flip(q.gold) : q.gold, false),
        );
        const observed = `[{"path":"a.ts","result":"${p.gold}","evidence":"a.ts:1"}]`;
        expect(re.test(reply(verdicts, observed)), `observed ${p.id}`).toBe(
          false,
        );
      });
    },
  );

  test.each(CASES)(
    "%s: still matches a gold reply in a json code fence amid prose",
    (_name, c) => {
      const re = new RegExp(patternOf(c));
      const fence = "```";
      const wrapped = `Here is the result.\n${fence}json\n${reply(goldVerdicts(c, false), "", true)}\n${fence}\nHope that helps.`;
      expect(re.test(wrapped)).toBe(true);
    },
  );

  // Known limit: a verdict object holding a brace (here inside gap) cannot be
  // closed by [^{}]*, so the grader reports no match for that probe.
  test.each(CASES)(
    "%s: [known limit] a gap containing a brace does not match",
    (_name, c) => {
      const re = new RegExp(patternOf(c));
      c.probes.forEach((p, i) => {
        const verdicts = goldVerdicts(c, false).map((v, j) =>
          j === i ? v.replace('"gap":""', '"gap":"use {x}"') : v,
        );
        expect(re.test(reply(verdicts)), `brace gap ${p.id}`).toBe(false);
      });
    },
  );
});
