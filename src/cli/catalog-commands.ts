import type { CatalogOverride } from "../internal/catalog.ts";
import {
  LEVELS,
  STYLES,
  type Level,
  type Style,
  type TopicId,
  type TopicType,
} from "../internal/schema.ts";
import {
  DEFAULT_STALE_DAYS,
  MAX_STALE_DAYS,
  isStale,
  newestEvidenceAt,
  utcDate,
} from "../internal/staleness.ts";
import {
  loadProfile,
  loadState,
  readEvidence,
  saveCatalogFile,
} from "../internal/store.ts";
import {
  CliUsageError,
  requireOneOf,
  requireTopicId,
  type ParsedArgs,
} from "./args.ts";
import {
  loadMergedCatalog,
  lockedState,
  requireCatalogEntry,
  type CommandEnv,
} from "./env.ts";

/**
 * One topic as printed by `topics`: the merged catalog entry joined with the
 * learner's stored level, the state's per-topic mute, and the topic's
 * evidence recency (`lastEvidenceAt`, `stale`).
 *
 * @example
 * ```ts
 * import type { CatalogTopicView } from "./catalog-commands.ts";
 * const view: CatalogTopicView = {
 *   id: "plan-mode",
 *   title: "Plan mode",
 *   type: "feature",
 *   targetLevel: "Applied",
 *   enabled: true,
 *   ambient: true,
 *   dependencies: [],
 *   keywords: ["plan mode"],
 *   level: "Unseen",
 *   introduced: false,
 *   muted: false,
 *   lastEvidenceAt: "2026-12-01",
 *   stale: false,
 * };
 * ```
 */
export interface CatalogTopicView {
  readonly id: TopicId;
  readonly title: string;
  readonly type: TopicType;
  readonly targetLevel: Level;
  /** Present only when the merged entry has a style. */
  readonly style?: Style;
  readonly enabled: boolean;
  /** `false` only when the entry is marked `ambient: false`; else `true`. */
  readonly ambient: boolean;
  readonly dependencies: readonly TopicId[];
  readonly keywords: readonly string[];
  /** The stored level, or `Unseen` when the profile has none. */
  readonly level: Level;
  readonly introduced: boolean;
  readonly muted: boolean;
  /**
   * The UTC date (`YYYY-MM-DD`) of the newest evidence event for the topic
   * at or after its `resetAt`, or `null` when there is none. Only the tail
   * of `evidence.jsonl` that `readEvidence` returns is considered.
   */
  readonly lastEvidenceAt: string | null;
  /**
   * `true` when the newest such event is more than `staleDays` days old;
   * `false` when exactly that old, in the future, or with no evidence.
   */
  readonly stale: boolean;
}

/**
 * A positive decimal integer, optionally with an all-zero fraction (`90.0`),
 * since Claude Code may render a number option that way.
 */
const STALE_DAYS_PATTERN = /^[1-9][0-9]*(\.0+)?$/;

/**
 * The `--stale-days` value as an integer from 1 to {@link MAX_STALE_DAYS},
 * or {@link DEFAULT_STALE_DAYS} when the flag is absent.
 */
function staleDaysOf(args: ParsedArgs): number {
  const raw = args.values.get("stale-days");
  if (raw === undefined) return DEFAULT_STALE_DAYS;
  if (!STALE_DAYS_PATTERN.test(raw)) throw new CliUsageError();
  const days = Number(raw);
  if (days > MAX_STALE_DAYS) throw new CliUsageError();
  return days;
}

/**
 * `topics [--stale-days <n>]`: every entry of the merged catalog (bundled
 * entries with the user's overrides applied, then custom topics), in
 * catalog order, joined with the profile and the state. Disabled entries
 * are listed with `enabled: false`; `ambient` is always present, `false`
 * only for an entry marked `ambient: false`. `shadowedCustom` (always
 * present, sorted, possibly empty) lists custom topic ids dropped because a
 * bundled topic already uses them.
 *
 * Each row also carries `lastEvidenceAt` and `stale` (see
 * {@link CatalogTopicView}), judged against `env.now` with the threshold
 * `--stale-days`: an integer from 1 to {@link MAX_STALE_DAYS}, optionally
 * written with an all-zero fraction (`90.0`); default
 * {@link DEFAULT_STALE_DAYS}. Evidence comes from `readEvidence`, which
 * reads only the tail of `evidence.jsonl` (at most `MAX_EVIDENCE_EVENTS`
 * events), so a topic whose only evidence is older than that tail shows
 * `lastEvidenceAt: null`. Staleness is informational: nothing is written
 * and no level changes.
 *
 * @returns The rows; `shadowedCustom`; `staleDays`, the threshold used, as
 * an integer; and `evidenceSkipped`, the count of evidence lines in the
 * tail that were skipped as malformed plus valid events ignored because
 * their `at` is after year 9999.
 * @throws CliUsageError when `--stale-days` is not such an integer (checked
 * before anything is read).
 * @throws MentorStateError when `catalog.json` fails to load or merge, or a
 * data file fails to read.
 *
 * @example
 * ```ts
 * import { topics } from "./catalog-commands.ts";
 * const { topics: rows, evidenceSkipped } = await topics(args, env);
 * const stale = rows.filter((row) => row.stale).map((row) => row.id);
 * ```
 */
export async function topics(
  args: ParsedArgs,
  env: CommandEnv,
): Promise<{
  readonly topics: readonly CatalogTopicView[];
  readonly shadowedCustom: readonly string[];
  readonly staleDays: number;
  readonly evidenceSkipped: number;
}> {
  const staleDays = staleDaysOf(args);
  const { entries, shadowedCustom } = await loadMergedCatalog(env);
  const profile = await loadProfile(env.dir, env.now);
  const state = await loadState(env.dir, env.now);
  const { events, skipped } = await readEvidence(env.dir);
  const { newest, outOfRange } = newestEvidenceAt(events, profile.topics);
  const muted = new Set<string>(state.mutedTopics);
  return {
    topics: entries.map((entry) => {
      const stored = Object.hasOwn(profile.topics, entry.id)
        ? profile.topics[entry.id]
        : undefined;
      const newestAt = newest.get(entry.id) ?? null;
      return {
        id: entry.id,
        title: entry.title,
        type: entry.type,
        targetLevel: entry.targetLevel,
        ...(entry.style !== undefined ? { style: entry.style } : {}),
        enabled: entry.enabled,
        ambient: entry.ambient !== false,
        dependencies: entry.dependencies,
        keywords: entry.keywords,
        level: stored?.level ?? "Unseen",
        introduced: stored?.introduced ?? false,
        muted: muted.has(entry.id),
        lastEvidenceAt: newestAt === null ? null : utcDate(newestAt),
        stale: isStale(newestAt, env.now, staleDays),
      };
    }),
    shadowedCustom,
    staleDays,
    evidenceSkipped: skipped + outOfRange,
  };
}

const OVERRIDE_OPTIONS = ["enabled", "target", "style"] as const;

/** `--enabled`, which must be exactly `true` or `false`, when given. */
function optionalEnabled(args: ParsedArgs): boolean | undefined {
  if (!args.values.has("enabled")) return undefined;
  return requireOneOf(args, "enabled", ["true", "false"] as const) === "true";
}

/**
 * The override fields the arguments set, or `null` for `--reset`. All
 * validation happens here, before anything is read or written.
 */
function requestedChange(args: ParsedArgs): CatalogOverride | null {
  const given = OVERRIDE_OPTIONS.filter((name) => args.values.has(name));
  if (args.booleans.has("reset")) {
    if (given.length > 0) throw new CliUsageError();
    return null;
  }
  if (given.length === 0) throw new CliUsageError();
  const enabled = optionalEnabled(args);
  const targetLevel = args.values.has("target")
    ? requireOneOf(args, "target", LEVELS)
    : undefined;
  const style = args.values.has("style")
    ? requireOneOf(args, "style", STYLES)
    : undefined;
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(targetLevel !== undefined ? { targetLevel } : {}),
    ...(style !== undefined ? { style } : {}),
  };
}

/** `overrides` without the entry for `topic`. */
function withoutTopic(
  overrides: Readonly<Record<string, CatalogOverride>>,
  topic: TopicId,
): Readonly<Record<string, CatalogOverride>> {
  return Object.fromEntries(
    Object.entries(overrides).filter(([id]) => id !== topic),
  );
}

/**
 * `set-topic-override`, with `--topic <id>` and any of
 * `--enabled <true|false>`, `--target <Level>`, `--style <style>`, or
 * `--reset` alone: edits the topic's override in
 * `catalog.json`, keeping custom topics, scoring and other overrides. The
 * given fields merge into any existing override for the topic; `--reset`
 * (allowed with `--topic` only) removes it, and is a no-op that writes
 * nothing when the topic has no override. Every argument is validated, and
 * the topic must be in the merged catalog, before anything is written.
 *
 * The arguments are validated first; then `catalog.json` is loaded, merged,
 * changed and saved under the data lock ({@link lockedState}), so a
 * concurrent writer cannot interleave (the topic check against the merged
 * catalog runs inside the lock, on the catalog actually changed). So with a
 * busy lock an unknown topic surfaces as `LOCK_TIMEOUT` (exit 1), not as a
 * usage error (exit 2).
 *
 * @returns The topic and its stored override (`{}` after `--reset`).
 * @throws CliUsageError for a malformed or unknown topic, a bad value, no
 * option, or `--reset` with another option.
 * @throws MentorStateError when `catalog.json` fails to load, merge or save.
 *
 * @example
 * ```ts
 * import { setTopicOverride } from "./catalog-commands.ts";
 * const { override } = await setTopicOverride(args, env);
 * // override: { enabled: false }
 * ```
 */
export async function setTopicOverride(
  args: ParsedArgs,
  env: CommandEnv,
): Promise<{ readonly topic: TopicId; readonly override: CatalogOverride }> {
  const topic = requireTopicId(args);
  const change = requestedChange(args);
  const override = await lockedState(env, async () => {
    const { file, entries } = await loadMergedCatalog(env);
    requireCatalogEntry(entries, topic);
    const overrides = file.user.overrides;
    const existing = Object.hasOwn(overrides, topic)
      ? overrides[topic]
      : undefined;
    if (change === null) {
      if (existing !== undefined) {
        await saveCatalogFile(env.dir, {
          ...file,
          user: { ...file.user, overrides: withoutTopic(overrides, topic) },
        });
      }
      return {};
    }
    const merged: CatalogOverride = { ...existing, ...change };
    await saveCatalogFile(env.dir, {
      ...file,
      user: { ...file.user, overrides: { ...overrides, [topic]: merged } },
    });
    return merged;
  });
  return { topic, override };
}
