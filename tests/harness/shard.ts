/* Within-file partitioning for the corpus-driven harnesses.
 *
 * vitest's --shard is FILE-granular, and this suite's wall time is dominated
 * by a few monster files (differential.test.ts iterates the whole corpus
 * sequentially in one worker), so a naive file shard leaves one shard nearly
 * as slow as the whole suite. CI therefore sets SCRIPTC_TEST_SHARD="i/n"
 * alongside --shard=i/n, and every harness that globs a big case list runs
 * it through shardSelect below: small files distribute by file, monster
 * files split by case.
 *
 * The assignment hashes each case's stable NAME — never its list index — so
 * a program keeps its shard when the corpus grows around it (compile caches
 * stay warm across corpus additions) and, since the hash maps every key to
 * exactly one shard in [1..n], the union of the n shards runs every case
 * exactly once by construction (shard.test.ts pins the property). Unset =
 * everything: local runs are unchanged.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export interface ShardSpec {
  /** 1-based shard index. */
  index: number;
  count: number;
}

/** Parse a shard spec of the form "i/n" (1 <= i <= n). Undefined when the
 * variable is unset or empty; malformed values throw — a typo silently
 * running everything (or nothing) would defeat the matrix. */
export function parseShardSpec(
  raw: string | undefined = process.env["SCRIPTC_TEST_SHARD"],
): ShardSpec | undefined {
  if (raw === undefined || raw === "") return undefined;
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(raw);
  if (!m) throw new Error(`SCRIPTC_TEST_SHARD must look like "2/3", got "${raw}"`);
  const index = Number(m[1]);
  const count = Number(m[2]);
  if (index > count) throw new Error(`SCRIPTC_TEST_SHARD index out of range: "${raw}"`);
  return { index, count };
}

/** The shard (1-based) a key belongs to among `count` shards: the first four
 * bytes of sha1(key) mod count — stable across runs, platforms, and corpus
 * growth. Total on its domain, so exactly one shard owns any key. */
export function shardOf(key: string, count: number): number {
  return (createHash("sha1").update(key).digest().readUInt32BE(0) % count) + 1;
}

/** Recorded seconds by key (a test file's repo-relative path, or a case's name). */
export type Times = Readonly<Record<string, number>>;

/** The checked-in table (shard-times.json, written by shard-times.mjs) for this platform. */
export function recordedTimes(kind: "files" | "cases", platform: NodeJS.Platform = process.platform): Times {
  const table = JSON.parse(readFileSync(new URL("./shard-times.json", import.meta.url), "utf8")) as Record<string, Record<string, Times>>;
  return table[platform === "win32" ? "win32" : "linux"]![kind]!;
}

/** A shard for every key, by recorded time: the recorded keys first, longest first, each to the least loaded shard; then the keys without a
 * record, in name order, each counted as the average. A key without a record never moves a recorded one, so a new file leaves those in place. */
export function balanceShards(keys: readonly string[], times: Times, count: number): Map<string, number> {
  const recorded = keys.filter((k) => times[k] !== undefined).sort((a, b) => times[b]! - times[a]! || (a < b ? -1 : 1));
  const unknown = keys.filter((k) => times[k] === undefined).sort();
  const all = Object.values(times);
  const average = all.length === 0 ? 1 : all.reduce((n, t) => n + t, 0) / all.length;
  const load = Array.from({ length: count }, () => 0);
  const owner = new Map<string, number>();
  for (const key of [...recorded, ...unknown]) {
    let least = 0;
    for (let i = 1; i < count; i++) if (load[i]! < load[least]!) least = i;
    load[least]! += times[key] ?? average;
    owner.set(key, least + 1);
  }
  return owner;
}

/** What a set of shards got wrong about `keys`: the ones nobody runs and the ones run more than once. Both empty = each exactly once. */
export function partitionFaults(keys: readonly string[], shards: readonly (readonly string[])[]): { lost: string[]; twice: string[] } {
  const seen = new Map<string, number>();
  for (const shard of shards) for (const key of shard) seen.set(key, (seen.get(key) ?? 0) + 1);
  return { lost: keys.filter((k) => !seen.has(k)), twice: keys.filter((k) => (seen.get(k) ?? 0) > 1) };
}

/** The subset of `items` this shard owns. No spec (the local default) or a
 * single shard returns the whole list unchanged. A case with a recorded time
 * (the heavy ones) is placed by balanceShards; every other one by its hash. */
export function shardSelect<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  spec: ShardSpec | undefined = parseShardSpec(),
  times: Times = recordedTimes("cases"),
): T[] {
  if (spec === undefined || spec.count === 1) return [...items];
  // over the whole table, never over `items`: a case's shard must not depend on which list it is selected from
  const heavy = balanceShards(Object.keys(times), times, spec.count);
  return items.filter((item) => {
    const key = keyOf(item);
    return (heavy.get(key) ?? shardOf(key, spec.count)) === spec.index;
  });
}

/** Suffix for describe titles so shard membership is visible in CI logs:
 * ", shard 2/3" under a spec, "" otherwise. */
export function shardSuffix(spec: ShardSpec | undefined = parseShardSpec()): string {
  return spec === undefined ? "" : `, shard ${spec.index}/${spec.count}`;
}

/** The part (1-based) a key belongs to among `parts` in-RUN slices.
 *
 * SALTED APART from shardOf on purpose. The CI shard hashes the same key,
 * and a second modulus of the SAME hash is not independent of the first
 * (h%12 decides h%3), so under `--shard=1/3` eight of twelve parts would
 * come back EMPTY while the suite still reported success. Total on its
 * domain like shardOf, so the union of the parts runs every case exactly
 * once — shard.test.ts pins the property for both. */
export function partOf(key: string, parts: number): number {
  return (
    (createHash("sha1").update("corpus-part\0").update(key).digest().readUInt32BE(0) % parts) + 1
  );
}

/** One part of one CI shard of `items`.
 *
 * vitest's pool is file-granular and isolates a process per file, so a
 * suite that walks the whole corpus inside ONE file is serial however many
 * workers the pool has — and the two corpus suites hold most of the gate's
 * tests. They are therefore declared as `parts` sibling entry files, each
 * passing its own index here. `parts <= 1` is the historical single-file
 * behavior, unchanged. */
export function corpusSlice<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  part: number,
  parts: number,
  spec: ShardSpec | undefined = parseShardSpec(),
): T[] {
  const selected = shardSelect(items, keyOf, spec);
  if (parts <= 1) return selected;
  return selected.filter((item) => partOf(keyOf(item), parts) === part);
}

/** Suffix for describe titles so PART membership is visible beside the CI
 * shard's: ", part 2/8" under a split, "" for the whole corpus. */
export function partSuffix(part: number, parts: number): string {
  return parts > 1 ? `, part ${part}/${parts}` : "";
}
