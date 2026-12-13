/**
 * Topic staleness for the `topics` listing: the newest evidence per topic
 * (honoring each topic's changelog `resetAt`), its UTC calendar date, and
 * the stale predicate. Pure: no I/O, no clock — the caller passes `now`.
 */

import type { Evidence, TopicId } from "./schema.ts";
import type { TopicProfile } from "./state-schema.ts";

/**
 * The staleness threshold, in days, when the caller gives none.
 *
 * @example
 * ```ts
 * import { DEFAULT_STALE_DAYS } from "./staleness.ts";
 * DEFAULT_STALE_DAYS; // 90
 * ```
 */
export const DEFAULT_STALE_DAYS = 90;

/**
 * The largest accepted staleness threshold, in days (about ten years).
 *
 * @example
 * ```ts
 * import { MAX_STALE_DAYS } from "./staleness.ts";
 * MAX_STALE_DAYS; // 3650
 * ```
 */
export const MAX_STALE_DAYS = 3650;

const DAY_MS = 86_400_000;

/**
 * The last millisecond of year 9999 (`9999-12-31T23:59:59.999Z`): the
 * largest `at` whose ISO date still has a four-digit year, so `utcDate`
 * always yields `YYYY-MM-DD`.
 */
const MAX_DATE_MS = 253_402_300_799_999;

/**
 * The result of {@link newestEvidenceAt}.
 *
 * @example
 * ```ts
 * import type { NewestEvidence } from "./staleness.ts";
 * const result: NewestEvidence = { newest: new Map(), outOfRange: 0 };
 * ```
 */
export interface NewestEvidence {
  /** The newest counting `at` per topic id; no key when none counts. */
  readonly newest: ReadonlyMap<TopicId, number>;
  /** How many events were ignored because `at` is after year 9999. */
  readonly outOfRange: number;
}

/**
 * The `at` of the newest evidence event per topic. An event counts only
 * when its `at` is at or after its topic's `resetAt` (when the profile holds
 * one; read with `Object.hasOwn`), and only when `at` falls within year 9999
 * or earlier — an event beyond that comes from a hand-edited file and is
 * ignored (and counted in `outOfRange`) rather than failing the listing. An
 * event before `resetAt` is ignored but not counted: it is valid, just
 * superseded. A topic with no counting event has no key in `newest`. File
 * order does not matter.
 *
 * The result is only as complete as `events`: `readEvidence` returns the
 * tail of `evidence.jsonl` (at most `MAX_EVIDENCE_EVENTS` events), so a
 * topic whose only evidence is older than that tail has no key.
 *
 * @param events - Validated evidence events, in any order.
 * @param profileTopics - The profile's `topics` record, for `resetAt`.
 * @returns The newest counting `at` per topic id, and the out-of-range
 * count.
 *
 * @example
 * ```ts
 * import { newestEvidenceAt } from "./staleness.ts";
 * const { newest, outOfRange } = newestEvidenceAt(events, profile.topics);
 * newest.get("plan-mode"); // e.g. 1765584000000, or undefined
 * ```
 */
export function newestEvidenceAt(
  events: readonly Evidence[],
  profileTopics: Readonly<Record<string, TopicProfile>>,
): NewestEvidence {
  const newest = new Map<TopicId, number>();
  let outOfRange = 0;
  for (const event of events) {
    const { topic, at } = event;
    if (at > MAX_DATE_MS) {
      outOfRange += 1;
      continue;
    }
    const resetAt = Object.hasOwn(profileTopics, topic)
      ? profileTopics[topic]?.resetAt
      : undefined;
    if (resetAt !== undefined && at < resetAt) continue;
    const current = newest.get(topic);
    if (current === undefined || at > current) newest.set(topic, at);
  }
  return { newest, outOfRange };
}

/**
 * The UTC calendar date (`YYYY-MM-DD`) of an epoch-millisecond timestamp.
 *
 * @param at - A non-negative timestamp within year 9999 or earlier, as
 * {@link newestEvidenceAt} returns; a later one yields a six-digit
 * extended year, not `YYYY-MM-DD`.
 * @throws RangeError when `at` is not a representable date (above
 * `8.64e15` ms).
 *
 * @example
 * ```ts
 * import { utcDate } from "./staleness.ts";
 * utcDate(86_400_000); // "1970-01-02"
 * ```
 */
export function utcDate(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/**
 * Whether evidence last seen at `newestAt` is stale at `now`: strictly more
 * than `staleDays` whole days old. Exactly `staleDays` old is not stale; an
 * event in the future is not stale; no evidence (`null`) is never stale.
 *
 * @param newestAt - The newest counting evidence `at`, or `null` for none.
 * @param now - The current time (epoch ms).
 * @param staleDays - The threshold in days, validated by the caller.
 *
 * @example
 * ```ts
 * import { isStale } from "./staleness.ts";
 * isStale(null, Date.now(), 90); // false
 * isStale(0, 91 * 86_400_000, 90); // true
 * ```
 */
export function isStale(
  newestAt: number | null,
  now: number,
  staleDays: number,
): boolean {
  return newestAt !== null && now - newestAt > staleDays * DAY_MS;
}
