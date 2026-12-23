/**
 * Property-based fuzz tests with fast-check, over the plugin code that reads
 * input the plugin does not write itself: the JSON Claude Code passes each
 * hook on stdin, the learner's data files (`state.json`, `profile.json`,
 * `catalog.json`, `evidence.jsonl`, `exam-items.jsonl`, `exam-pending.json`),
 * and an export bundle the learner imports. A data file can be edited by hand
 * or torn by a crash, and a bundle can come from anywhere, so none of these
 * is trusted to be well formed.
 *
 * The Vitest suite in `tests/` holds the example tests and needs no extra
 * library. These add generated inputs and shrinking, so a failure is reported
 * as its smallest input. Most inputs are mutations of the golden bundles in
 * `tests/internal/fixtures/`, so they get past the outer checks and reach the
 * deep ones. OpenSSF Scorecard's Fuzzing check (`checks/raw/fuzzing.go` in
 * ossf/scorecard) counts a `from "fast-check"` import in a `.js`, `.jsx`,
 * `.ts` or `.tsx` file, and never looks at `.mjs`, which is why this file is
 * `.js`.
 *
 * The file sits outside Vitest's `tests/` patterns and `node --test`'s
 * default patterns on purpose: `pnpm verify` must pass without installing
 * anything here. Run it with
 *   npm ci --ignore-scripts --prefix tools/fuzz
 *   node --test tools/fuzz/properties.js
 *
 * Every run draws a new random seed, so CI keeps searching new inputs. A
 * failure prints its seed and path; `FUZZ_SEED=<seed>` replays the run.
 */
import assert from "node:assert/strict";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import * as fc from "fast-check";
import { runHookCore, MAX_CONTEXT_CHARS } from "../../src/hooks/runtime.ts";
import { postCompactHandler } from "../../src/hooks/handlers/post-compact.ts";
import { postToolUseHandler } from "../../src/hooks/handlers/post-tool-use.ts";
import { sessionStartHandler } from "../../src/hooks/handlers/session-start.ts";
import { stopHandler } from "../../src/hooks/handlers/stop.ts";
import { userPromptSubmitHandler } from "../../src/hooks/handlers/user-prompt-submit.ts";
import { isMentorStateError } from "../../src/internal/errors.ts";
import {
  parseCatalogFile,
  serializeCatalogFile,
} from "../../src/internal/catalog-file.ts";
import {
  MAX_EXAM_ITEM_LINE_BYTES,
  parseExamItem,
  parsePendingExam,
} from "../../src/internal/exam-schema.ts";
import { loadPending, readExamItems } from "../../src/internal/exam-store.ts";
import {
  parseBundle,
  serializeBundle,
} from "../../src/internal/export-bundle.ts";
import {
  exportBundle,
  importBundleFromFile,
} from "../../src/internal/export.ts";
import { MAX_EVIDENCE_LINE_BYTES } from "../../src/internal/fs-atomic.ts";
import { parseEvidence } from "../../src/internal/schema.ts";
import {
  clampProfileToNow,
  clampStateToNow,
  parseProfile,
  parseState,
} from "../../src/internal/state-schema.ts";
import {
  loadCatalogFile,
  loadProfile,
  loadState,
  readEvidence,
} from "../../src/internal/store.ts";

/** `FUZZ_SCALE=20` runs every property twenty times as often, for a deeper local search. */
const SCALE = Math.max(1, Math.floor(Number(process.env.FUZZ_SCALE)) || 1);
const RUNS = { numRuns: 200 * SCALE };
/** Fewer runs for properties that write a data directory on every run. */
const IO_RUNS = { numRuns: 60 * SCALE };
if (process.env.FUZZ_SEED !== undefined && process.env.FUZZ_SEED !== "") {
  const seed = Number(process.env.FUZZ_SEED);
  if (!Number.isInteger(seed)) throw new Error("FUZZ_SEED must be an integer");
  fc.configureGlobal({ seed });
}
const NOW = 1_700_000_000_000;

const FIXTURES = new URL("../../tests/internal/fixtures/", import.meta.url);
const SEEDS = [
  "bundle-v1.json",
  "bundle-v1-exam.json",
  "bundle-v1-voids.json",
  "bundle-v1-legacy-format.json",
].map((name) => JSON.parse(readFileSync(new URL(name, FIXTURES), "utf8")));
/** The golden bundles that carry an exam item log. */
const EXAM_SEEDS = SEEDS.filter((b) => (b.examItems ?? []).length > 0);

/** A valid `exam-pending.json`: no golden bundle carries one. */
const PENDING = {
  v: 1,
  track: "CCAR-F",
  mode: "drill",
  createdAt: 1_699_999_000_000,
  items: [
    { objective: "D1.2", topic: "plan-mode", kind: "single", key: ["A"] },
    { objective: "D2.1", topic: "hooks", kind: "multiple", key: ["B", "D"] },
  ],
};

const scratch = [];
/** A fresh directory under the system temp folder, removed after the run. */
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "m3l-fuzz-"));
  scratch.push(dir);
  return dir;
}
after(() => {
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A marker that no fixed message contains: if it shows up, input was echoed. */
const MARKER = "ZQX-ECHO-";

/** Values that sit on the edges the parsers check: types, signs, bounds, NUL. */
const edgeValue = fc.oneof(
  fc.constantFrom(
    null,
    true,
    false,
    0,
    -1,
    0.5,
    1e308,
    Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER + 2,
    "",
    " ",
    "\0",
    "a\nb",
    "__proto__",
    "constructor",
    {},
    [],
    [null],
  ),
  fc.string({ maxLength: 12 }).map((s) => MARKER + s),
  fc.jsonValue({ maxDepth: 3 }),
);

/** Every path (as a key list) to a value inside a JSON value, the root included. */
function paths(value, prefix = [], out = []) {
  out.push(prefix);
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value))
      paths(value[key], [...prefix, key], out);
  }
  return out;
}

/** Sets an own property, even one named `__proto__`, the way JSON.parse does. */
function setOwn(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** One edit at a path picked by `pick`: replace the value, delete it, or add a key. */
const mutation = fc.record({
  pick: fc.nat(),
  op: fc.constantFrom("replace", "replace", "delete", "insert"),
  key: fc.oneof(
    fc.constantFrom("__proto__", "constructor", "toString", "0", "length"),
    fc.string({ maxLength: 8 }),
    fc.string({ maxLength: 8 }).map((s) => MARKER + s),
  ),
  value: edgeValue,
});

/**
 * Applies `edits` to a deep copy of `seed`, and returns the result as
 * JSON.parse would give it back from a file.
 */
function mutate(seed, edits) {
  const root = { seed: structuredClone(seed) };
  for (const edit of edits) {
    const all = paths(root.seed, ["seed"]);
    const target = all[edit.pick % all.length];
    const parent = target.slice(0, -1).reduce((node, key) => node[key], root);
    const key = target[target.length - 1];
    if (edit.op === "replace") {
      setOwn(parent, key, structuredClone(edit.value));
    } else if (edit.op === "delete") {
      if (Array.isArray(parent)) parent.splice(Number(key), 1);
      else if (parent !== root) delete parent[key];
    } else {
      const node = parent[key];
      if (Array.isArray(node)) node.push(structuredClone(edit.value));
      else if (node !== null && typeof node === "object") {
        setOwn(node, edit.key, structuredClone(edit.value));
      }
    }
  }
  const text = JSON.stringify(root.seed);
  return text === undefined ? null : JSON.parse(text);
}

/** A bundle near one of the golden bundles. */
const nearBundle = fc
  .tuple(fc.constantFrom(...SEEDS), fc.array(mutation, { maxLength: 4 }))
  .map(([seed, edits]) => mutate(seed, edits));

/** A section of a golden bundle, then mutated. */
function nearSection(pickSection, seeds = SEEDS) {
  return fc
    .tuple(fc.constantFrom(...seeds), fc.array(mutation, { maxLength: 4 }))
    .map(([seed, edits]) => mutate(pickSection(seed), edits));
}

/** Any input a parser could see: plain JSON values, or a mutated section. */
function parserInput(pickSection, seeds) {
  return fc.oneof(
    nearSection(pickSection, seeds),
    fc.jsonValue({ maxDepth: 4 }),
  );
}

/** A Parsed result: `{ ok: true, value }` or `{ ok: false, reason }` with a non-empty reason. */
function assertParsed(result) {
  assert.equal(typeof result, "object");
  if (result.ok) {
    assert.equal(result.ok, true);
    assert.ok(Object.hasOwn(result, "value"));
  } else {
    assert.equal(result.ok, false);
    assert.equal(typeof result.reason, "string");
    assert.notEqual(result.reason, "");
  }
}

/** The value as it would come back from a file. */
const roundTrip = (value) => JSON.parse(JSON.stringify(value));

const PARSERS = [
  { name: "parseState", parse: parseState, pick: (b) => b.state },
  { name: "parseProfile", parse: parseProfile, pick: (b) => b.profile },
  {
    name: "parseCatalogFile",
    parse: parseCatalogFile,
    pick: (b) => b.catalog,
    toJson: serializeCatalogFile,
  },
  { name: "parseEvidence", parse: parseEvidence, pick: (b) => b.evidence[0] },
  {
    name: "parseExamItem",
    parse: parseExamItem,
    pick: (b) => b.examItems[0],
    seeds: EXAM_SEEDS,
  },
  {
    name: "parsePendingExam",
    parse: parsePendingExam,
    pick: () => PENDING,
  },
];

describe("data file parsers: never throw, and accept their own output", () => {
  for (const { name, parse, pick, seeds, toJson = (v) => v } of PARSERS) {
    it(`${name} returns a Parsed result on any JSON value, and is idempotent`, async () => {
      await fc.assert(
        fc.property(parserInput(pick, seeds), (input) => {
          const result = parse(input);
          assertParsed(result);
          if (!result.ok) {
            assert.ok(
              !result.reason.includes(MARKER),
              `${name} echoed input: ${result.reason}`,
            );
            return;
          }
          const again = parse(roundTrip(toJson(result.value)));
          assert.ok(
            again.ok,
            `${name} rejected its own output: ${again.reason}`,
          );
          assert.deepEqual(again.value, result.value);
        }),
        RUNS,
      );
    });
  }
});

/** A data file's text: a mutated section, random text, or a torn copy of either. */
function fileText(pickSection) {
  const json = nearSection(pickSection).map(
    (v) => `${JSON.stringify(v, null, 2)}\n`,
  );
  return fc.oneof(
    json,
    fc
      .tuple(json, fc.nat())
      .map(([text, cut]) => text.slice(0, cut % (text.length + 1))),
    json.map((text) => `\uFEFF${text}`),
    fc.string({ unit: "binary", maxLength: 200 }),
  );
}

/**
 * What a loader must do with `text`, worked out without the loader: the
 * parsed value, or the error code it must throw. A byte order mark is not
 * stripped, so a file that starts with one is not valid JSON.
 */
function expectedLoad(text, parse) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return { code: "PARSE_FAILED" };
  }
  const parsed = parse(raw);
  return parsed.ok ? { value: parsed.value } : { code: "VALIDATION_FAILED" };
}

describe("data file loaders: load a good file, reject a bad one with a typed error that quotes nothing", () => {
  const loaders = [
    {
      file: "state.json",
      load: (dir) => loadState(dir, NOW),
      parse: parseState,
      expect: (value) => clampStateToNow(value, NOW),
      pick: (b) => b.state,
    },
    {
      file: "profile.json",
      load: (dir) => loadProfile(dir, NOW),
      parse: parseProfile,
      expect: (value) => clampProfileToNow(value, NOW),
      pick: (b) => b.profile,
    },
    {
      file: "catalog.json",
      load: (dir) => loadCatalogFile(dir),
      parse: parseCatalogFile,
      expect: (value) => value,
      pick: (b) => b.catalog,
    },
    {
      file: "exam-pending.json",
      load: (dir) => loadPending(dir),
      parse: parsePendingExam,
      expect: (value) => value,
      pick: () => PENDING,
    },
  ];
  for (const { file, load, parse, expect, pick } of loaders) {
    it(`loads ${file} exactly when it parses, or throws a MentorStateError`, async () => {
      const dir = tempDir();
      await fc.assert(
        fc.asyncProperty(fileText(pick), async (text) => {
          const target = join(dir, file);
          writeFileSync(target, text);
          // Read back: a lone surrogate is stored as U+FFFD.
          const want = expectedLoad(readFileSync(target, "utf8"), parse);
          let loaded;
          try {
            loaded = await load(dir);
          } catch (error) {
            assert.ok(isMentorStateError(error), `${file}: ${String(error)}`);
            assert.equal(error.code, want.code, `${file}: ${error.message}`);
            assert.ok(
              !error.message.includes(MARKER),
              `${file} echoed input: ${error.message}`,
            );
            assert.ok(
              !error.message.includes("\n"),
              `${file}: a multi-line message`,
            );
            return;
          }
          assert.equal(want.code, undefined, `${file} loaded a bad file`);
          assert.deepEqual(loaded, expect(want.value));
        }),
        IO_RUNS,
      );
    });
  }

  const logs = [
    {
      file: "evidence.jsonl",
      read: async (dir) => {
        const r = await readEvidence(dir);
        return {
          values: r.events,
          skipped: r.skipped,
          parse: parseEvidence,
          maxLineBytes: MAX_EVIDENCE_LINE_BYTES,
        };
      },
      pick: (b) => b.evidence[0],
    },
    {
      file: "exam-items.jsonl",
      read: async (dir) => {
        const r = await readExamItems(dir);
        return {
          values: r.items,
          skipped: r.skipped,
          parse: parseExamItem,
          maxLineBytes: MAX_EXAM_ITEM_LINE_BYTES,
        };
      },
      pick: (b) => b.examItems[0],
      seeds: EXAM_SEEDS,
    },
  ];
  for (const { file, read, pick, seeds } of logs) {
    it(`reads ${file} line by line, keeping exactly the good lines`, async () => {
      const dir = tempDir();
      const line = fc.oneof(
        nearSection(pick, seeds).map((v) => JSON.stringify(v)),
        fc
          .string({ unit: "binary", maxLength: 60 })
          .map((s) => s.replace(/\n/g, " ")),
      );
      await fc.assert(
        fc.asyncProperty(
          fc.array(line, { maxLength: 12 }),
          fc.boolean(),
          async (lines, endNewline) => {
            writeFileSync(
              join(dir, file),
              lines.join("\n") + (endNewline ? "\n" : ""),
            );
            const { values, skipped, parse, maxLineBytes } = await read(dir);
            // Empty lines are dropped, and every other line is kept or
            // skipped. The inputs stay far below the tail window and the caps.
            const written = readFileSync(join(dir, file), "utf8")
              .split("\n")
              .filter((l) => l !== "");
            const good = [];
            for (const l of written) {
              // A line longer than an appended line can be is skipped unread.
              if (Buffer.byteLength(l, "utf8") + 1 > maxLineBytes) continue;
              let parsed;
              try {
                parsed = parse(JSON.parse(l));
              } catch {
                parsed = { ok: false };
              }
              if (parsed.ok) good.push(parsed.value);
            }
            assert.equal(values.length + skipped, written.length);
            assert.deepEqual(values, good, `${file}: kept the wrong lines`);
          },
        ),
        IO_RUNS,
      );
    });
  }
});

describe("export bundles: parse, serialize and import", () => {
  it("serializeBundle output parses back to the same bundle", async () => {
    await fc.assert(
      fc.property(nearBundle, (input) => {
        const result = parseBundle(input);
        assertParsed(result);
        if (!result.ok) {
          assert.ok(
            !result.reason.includes(MARKER),
            `parseBundle echoed input: ${result.reason}`,
          );
          return;
        }
        const again = parseBundle(JSON.parse(serializeBundle(result.value)));
        assert.ok(again.ok, again.reason);
        assert.deepEqual(again.value, result.value);
      }),
      RUNS,
    );
  });

  const bundleText = fc.oneof(
    nearBundle.map((b) => JSON.stringify(b, null, 2)),
    nearBundle.map((b) => `\uFEFF${JSON.stringify(b)}`),
    fc
      .tuple(nearBundle, fc.nat())
      .map(([b, cut]) => JSON.stringify(b).slice(0, cut % 2000)),
    fc.string({ unit: "binary", maxLength: 200 }),
  );

  it("imports a file only when it parses, and exports back what it imported", async () => {
    await fc.assert(
      fc.asyncProperty(bundleText, async (text) => {
        const dir = tempDir();
        const source = join(dir, "bundle.json");
        const data = join(dir, "data");
        writeFileSync(source, text);
        let imported = true;
        try {
          await importBundleFromFile(data, source, { replace: true });
        } catch (error) {
          imported = false;
          assert.ok(isMentorStateError(error), String(error));
          assert.equal(error.code, "IMPORT_INVALID", error.message);
          assert.ok(
            !error.message.includes(MARKER),
            `import echoed input: ${error.message}`,
          );
        }
        const bom = text.startsWith("\uFEFF") ? 1 : 0;
        let parsed;
        try {
          parsed = parseBundle(JSON.parse(text.slice(bom)));
        } catch {
          parsed = { ok: false };
        }
        assert.equal(imported, parsed.ok, "import and parseBundle disagree");
        if (!imported) return;
        const { bundle } = await exportBundle(data, Number.MAX_SAFE_INTEGER);
        const want = parsed.value;
        for (const section of [
          "state",
          "profile",
          "catalog",
          "goals",
          "evidence",
        ]) {
          assert.deepEqual(
            bundle[section],
            want[section],
            `${section} changed in the round trip`,
          );
        }
        assert.deepEqual(
          bundle.examItems,
          want.examItems ?? [],
          "examItems changed in the round trip",
        );
      }),
      IO_RUNS,
    );
  });
});

/** Every stderr note is one line in the documented shape, or nothing. */
function assertNote(stderr, name) {
  if (stderr === "") return;
  assert.ok(stderr.endsWith("\n"), "stderr note lacks its newline");
  assert.ok(!stderr.slice(0, -1).includes("\n"), "stderr note spans lines");
  assert.ok(
    stderr.startsWith(`m3l-mentor: ${name}: `),
    `stderr note: ${stderr}`,
  );
}

/** stdout is nothing, or one JSON document whose hookEventName is the hook's. */
function assertStdout(stdout, name) {
  if (stdout === "") return null;
  assert.ok(stdout.endsWith("\n"));
  const doc = JSON.parse(stdout);
  assert.equal(typeof doc, "object");
  assert.ok(!Object.hasOwn(doc, "note"), "note leaked to stdout");
  if (Object.hasOwn(doc, "hookSpecificOutput")) {
    assert.equal(doc.hookSpecificOutput.hookEventName, name);
  }
  return doc;
}

/** Text a hook could receive on stdin. */
const stdinText = fc.oneof(
  fc.string({ unit: "binary", maxLength: 120 }),
  fc.json({ maxDepth: 4 }),
  fc.jsonValue({ maxDepth: 3 }).map((v) => ` ${JSON.stringify(v)}\n`),
  fc
    .dictionary(fc.string({ maxLength: 10 }), fc.jsonValue({ maxDepth: 2 }))
    .map((v) => JSON.stringify(v)),
  fc.constantFrom(
    '{"__proto__":{"x":1}}',
    "\uFEFF{}",
    "{}{}",
    "[]",
    "null",
    "",
  ),
);

describe("hook runtime: stdin parsing and output", () => {
  it("passes a JSON object to the handler, and ignores anything else with a fixed note", async () => {
    const dir = tempDir();
    await fc.assert(
      fc.asyncProperty(stdinText, async (text) => {
        let seen;
        const result = await runHookCore(
          "Fuzz",
          { stdinText: text, env: { CLAUDE_PLUGIN_DATA: dir }, now: NOW },
          (payload) => {
            seen = payload;
            return Promise.resolve(null);
          },
          { catalog: false },
        );
        let expected;
        try {
          expected = JSON.parse(text);
        } catch {
          expected = undefined;
        }
        const isObject =
          typeof expected === "object" &&
          expected !== null &&
          !Array.isArray(expected);
        assert.equal(result.stdout, "");
        if (isObject) {
          assert.deepEqual(seen, expected);
          assert.equal(result.stderr, "");
        } else {
          assert.equal(seen, undefined);
          assert.equal(
            result.stderr,
            "m3l-mentor: Fuzz: stdin is not a JSON object; ignored\n",
          );
        }
      }),
      RUNS,
    );
  });

  /** Long text, lone surrogates included, built cheaply by repetition. */
  const longText = fc
    .tuple(
      fc.string({ unit: "binary", minLength: 1, maxLength: 16 }),
      fc.nat({ max: 1500 }),
    )
    .map(([s, n]) => s.repeat(n));
  const wellFormed = fc
    .tuple(
      fc.string({ unit: "grapheme", minLength: 1, maxLength: 8 }),
      fc.nat({ max: 3000 }),
    )
    .map(([s, n]) => s.repeat(n));

  it("caps the free text, keeps it well formed, and never prints the note", async () => {
    const dir = tempDir();
    const output = fc.record(
      {
        systemMessage: fc.oneof(longText, wellFormed),
        hookSpecificOutput: fc.record(
          {
            hookEventName: fc.string(),
            additionalContext: fc.oneof(longText, wellFormed),
          },
          { requiredKeys: [] },
        ),
        note: fc.string({ maxLength: 40 }),
      },
      { requiredKeys: [] },
    );
    await fc.assert(
      fc.asyncProperty(output, async (out) => {
        const result = await runHookCore(
          "Fuzz",
          { stdinText: "{}", env: { CLAUDE_PLUGIN_DATA: dir }, now: NOW },
          () => Promise.resolve(out),
          { catalog: false },
        );
        assertNote(result.stderr, "Fuzz");
        const doc = assertStdout(result.stdout, "Fuzz");
        if (doc === null) return;
        const texts = [
          [out.systemMessage, doc.systemMessage],
          [
            out.hookSpecificOutput?.additionalContext,
            doc.hookSpecificOutput?.additionalContext,
          ],
        ];
        for (const [given, printed] of texts) {
          if (given === undefined) continue;
          assert.ok(
            printed.length <= MAX_CONTEXT_CHARS,
            `printed ${printed.length} chars`,
          );
          if (given.length <= MAX_CONTEXT_CHARS) assert.equal(printed, given);
          else assert.ok(printed.endsWith("…"));
          if (given.isWellFormed())
            assert.ok(printed.isWellFormed(), "the cap split a surrogate pair");
        }
      }),
      RUNS,
    );
  });

  it("turns any thrown value into one note that does not echo its message", async () => {
    const dir = tempDir();
    const thrown = fc.oneof(
      fc.anything(),
      fc.string().map((s) => new Error(MARKER + s)),
      fc.tuple(fc.string(), fc.string()).map(([name, s]) => {
        const error = new TypeError(MARKER + s);
        error.name = name;
        return error;
      }),
      fc.constant(
        Object.defineProperty(new Error(MARKER), "name", {
          get() {
            throw new Error(MARKER);
          },
        }),
      ),
    );
    await fc.assert(
      fc.asyncProperty(thrown, async (value) => {
        const result = await runHookCore(
          "Fuzz",
          { stdinText: "{}", env: { CLAUDE_PLUGIN_DATA: dir }, now: NOW },
          () => Promise.reject(value),
          { catalog: false },
        );
        assert.equal(result.stdout, "");
        assertNote(result.stderr, "Fuzz");
        assert.notEqual(result.stderr, "");
        let name;
        try {
          name = value instanceof Error ? value.name : MARKER;
        } catch {
          name = "a throwing getter";
        }
        // The error's name is printed on purpose: only its message must stay out.
        if (typeof name === "string" && name.includes(MARKER)) return;
        assert.ok(!result.stderr.includes(MARKER), `echoed: ${result.stderr}`);
      }),
      RUNS,
    );
  });
});

/** A hook payload: the fields Claude Code sends, with right or wrong types, plus extras. */
function hookPayload(dir) {
  const anyValue = fc.oneof(edgeValue, fc.jsonValue({ maxDepth: 2 }));
  const text = fc.oneof(
    fc.string({ maxLength: 60 }),
    fc.string({ unit: "grapheme", maxLength: 200 }),
    anyValue,
  );
  const where = fc.oneof(
    fc.constantFrom(dir, join(dir, "missing"), "/", "relative/path", ""),
    anyValue,
  );
  return fc.record(
    {
      session_id: fc.oneof(fc.constantFrom("sess-1", "sess-2", ""), text),
      transcript_path: fc.oneof(
        fc.constant(join(dir, "missing.jsonl")),
        anyValue,
      ),
      cwd: where,
      hook_event_name: text,
      prompt: fc.oneof(
        text,
        fc.constantFrom(
          "how do I use plan mode?",
          "explain hooks",
          "stop tips",
          "stop tips for now",
          "stop tips about hooks",
          "resume tips",
          "just tell me",
          "/clear",
        ),
      ),
      source: fc.oneof(
        fc.constantFrom("startup", "resume", "clear", "compact"),
        text,
      ),
      tool_name: fc.oneof(
        fc.constantFrom("Bash", "Edit", "Task", "Skill", "EnterPlanMode"),
        text,
      ),
      tool_input: fc.oneof(
        fc.record(
          { command: text, skill: text, file_path: where },
          { requiredKeys: [] },
        ),
        anyValue,
      ),
      tool_response: anyValue,
      stop_hook_active: fc.oneof(fc.boolean(), anyValue),
      trigger: text,
      [MARKER]: anyValue,
    },
    { requiredKeys: [] },
  );
}

describe("hook handlers: any payload gets an answer or a quiet note", () => {
  const hooks = [
    ["SessionStart", sessionStartHandler],
    ["UserPromptSubmit", userPromptSubmitHandler],
    ["PostToolUse", postToolUseHandler],
    ["PostCompact", postCompactHandler],
    ["Stop", stopHandler],
  ];
  for (const [name, handler] of hooks) {
    it(`${name} never fails on a generated payload`, async () => {
      // Start from a learner with history, so the handlers reach past their
      // empty-state branches. Each run gets its own copy, so a failure does
      // not depend on what earlier runs wrote and replays on its own.
      const dir = tempDir();
      const source = join(dir, "seed.json");
      const template = join(dir, "template");
      writeFileSync(source, JSON.stringify(SEEDS[1]));
      await importBundleFromFile(template, source, { replace: true });
      await fc.assert(
        fc.asyncProperty(hookPayload(dir), async (payload) => {
          const data = join(dir, "data");
          rmSync(data, { recursive: true, force: true });
          cpSync(template, data, { recursive: true });
          const result = await runHookCore(
            name,
            {
              stdinText: JSON.stringify(payload),
              env: { CLAUDE_PLUGIN_DATA: data },
              now: NOW,
            },
            handler,
          );
          assertStdout(result.stdout, name);
          assertNote(result.stderr, name);
          assert.ok(
            !result.stderr.includes(MARKER),
            `echoed: ${result.stderr}`,
          );
          // describeError prints any error but a MentorStateError as
          // `Name: Name`, and a thrown non-Error as `UnknownError: ...`:
          // either means the handler crashed on the payload.
          assert.doesNotMatch(result.stderr, /: ([^:\n]+): \1\n$/);
          assert.doesNotMatch(result.stderr, /: UnknownError: /);
        }),
        IO_RUNS,
      );
    });
  }
});
