/* Turns a --layout-profile run's log into the order file --layout-order reads (see runtime/src/scr_layout_prof.c for the log).
 *
 * The log names, per function that ran, the number of recording WINDOWS it ran in (the runtime re-arms its probes at the event loop's idle
 * seam every half second), the last EPOCH it ran in and when it first ran in that epoch. An epoch ends only when the caller sends SIGUSR1.
 *   - with the signal (two or more epochs): the order is last epoch (highest first), then first run. The steady set comes first, the code
 *     that only startup needed last.
 *   - without it: the order is window count (highest first), then first run. Code that keeps being run is in many windows, startup code in
 *     the few that cover startup, so no one has to say where startup ended.
 * What the log never saw is cold and is simply not listed (the consumer puts unlisted functions last). Symbols come from `nm` (binutils or
 * llvm-nm): the binary is the one that ran. A version 1 log (one line per first entry and epoch) is still read. */
import { execFileSync } from "node:child_process";

interface Sym {
  addr: number;
  size: number;
  name: string;
}

function readSymbols(exe: string): Sym[] {
  let out = "";
  const tried: string[] = [];
  for (const tool of ["nm", "llvm-nm"]) {
    try {
      out = execFileSync(tool, ["-S", "--defined-only", exe], { encoding: "utf8", maxBuffer: 1 << 30 });
      break;
    } catch {
      tried.push(tool);
    }
  }
  if (out === "") throw new Error(`layout-order: could not read symbols of ${exe} (tried ${tried.join(", ")})`);
  const syms: Sym[] = [];
  for (const line of out.split("\n")) {
    const p = line.trim().split(/\s+/);
    if (p.length !== 4) continue;
    const kind = p[2]!;
    if (kind !== "t" && kind !== "T" && kind !== "w" && kind !== "W") continue;
    syms.push({ addr: parseInt(p[0]!, 16), size: parseInt(p[1]!, 16), name: p[3]! });
  }
  syms.sort((a, b) => a.addr - b.addr);
  return syms;
}

function symbolAt(syms: readonly Sym[], addr: number): string | undefined {
  let lo = 0;
  let hi = syms.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (syms[mid]!.addr <= addr) lo = mid + 1;
    else hi = mid - 1;
  }
  const s = syms[hi];
  if (s === undefined) return undefined;
  return addr < s.addr + Math.max(s.size, 1) ? s.name : undefined;
}

/** What a profile says about the run itself: TCP servers that started listening and connections they accepted (version 2; else 0). */
export function layoutProfileTraffic(profile: string): { listens: number; accepts: number } {
  const head = /^# scr-layout-profile 2 [^\n]*? listens=(\d+) accepts=(\d+)/.exec(profile);
  return head === null ? { listens: 0, accepts: 0 } : { listens: Number(head[1]), accepts: Number(head[2]) };
}

/** A name is dropped from an order file once this many runs in a row did not record it. */
const FORGET_AFTER_RUNS = 3;

const KEPT_HEADER = /^# tier: not seen in the last (\d+) run\(s\)/;

/** The new run's order followed by what the previous file listed and this run did not record: a run that covers less than an earlier one
 * costs little, and no threshold has to say which run was good. Only names the binary still defines are carried, grouped by how many runs
 * in a row missed them (fewest first, each group in the previous file's order), and a name is forgotten after FORGET_AFTER_RUNS of them.
 * The group headers are comments, so the file reads like any other order file. */
export function mergeLayoutOrder(fresh: string, previous: string, defined: ReadonlySet<string>): string {
  const listed = new Set(fresh.split("\n").filter((l) => l !== "" && !l.startsWith("#")));
  const kept: string[][] = Array.from({ length: FORGET_AFTER_RUNS - 1 }, () => []);
  let age = 0;
  for (const raw of previous.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#")) {
      age = Number(KEPT_HEADER.exec(line)?.[1] ?? 0);
      continue;
    }
    if (line === "" || listed.has(line) || !defined.has(line)) continue;
    listed.add(line);
    kept[age]?.push(line);
  }
  let out = fresh;
  kept.forEach((names, i) => {
    if (names.length > 0) out += `# tier: not seen in the last ${i + 1} run(s), kept from an earlier one\n${names.join("\n")}\n`;
  });
  return out;
}

/** The function names a binary defines. */
export function definedFunctionNames(exe: string): Set<string> {
  return new Set(readSymbols(exe).map((s) => s.name));
}

interface Seen {
  epoch: number;
  first: number;
  windows: number;
}

export function layoutOrderFromProfile(exe: string, profile: string): string {
  const lines = profile.split("\n");
  const head = /^# scr-layout-profile ([12]) base=([0-9a-f]+) guards=(\d+) epochs=(\d+)/.exec(lines[0] ?? "");
  if (head === null) throw new Error("layout-order: not a scr-layout-profile file (version 1 or 2)");
  const version = Number(head[1]);
  const base = parseInt(head[2]!, 16);
  const entries: { off: number; epoch: number; first: number; windows: number }[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (version === 2) {
      const m = /^([0-9a-f]+) (\d+) (\d+) (\d+)$/.exec(lines[i]!);
      if (m !== null) entries.push({ off: parseInt(m[1]!, 16), epoch: Number(m[2]), first: Number(m[3]), windows: Number(m[4]) });
    } else {
      const m = /^(\d+) ([0-9a-f]+)$/.exec(lines[i]!);
      if (m !== null) entries.push({ off: parseInt(m[2]!, 16), epoch: Number(m[1]), first: i, windows: 0 });
    }
  }
  const syms = readSymbols(exe);
  // A PIE's symbols are image-relative (offset = address); a fixed-address executable's are absolute (base + offset).
  const hits = (shift: number): number => {
    let n = 0;
    for (const e of entries.slice(0, 200)) if (symbolAt(syms, e.off + shift) !== undefined) n++;
    return n;
  };
  const shift = hits(0) >= hits(base) ? 0 : base;
  const seen = new Map<string, Seen>();
  for (const e of entries) {
    const name = symbolAt(syms, e.off + shift);
    if (name === undefined) continue;
    const cur = seen.get(name);
    if (cur === undefined) seen.set(name, { epoch: e.epoch, first: e.first, windows: e.windows });
    else {
      cur.windows = Math.max(cur.windows, e.windows);
      if (e.epoch > cur.epoch) {
        cur.epoch = e.epoch;
        cur.first = e.first;
      }
    }
  }
  const signalled = Number(head[4]) > 1;
  const tierOf = (s: Seen): number => (signalled || version === 1 ? s.epoch : s.windows);
  const ordered = [...seen.entries()].sort((a, b) => (tierOf(a[1]) !== tierOf(b[1]) ? tierOf(b[1]) - tierOf(a[1]) : a[1].first - b[1].first));
  const byWindows = !signalled && version === 2;
  const out: string[] = [
    `# scriptc layout order: ${ordered.length} functions, ${byWindows ? "window-count tiers (highest first = the code that keeps running)" : "last-epoch tiers (highest first = steady set; epoch 0 only = startup-only)"}`,
  ];
  let tier = -1;
  for (const [name, v] of ordered) {
    if (tierOf(v) !== tier) {
      tier = tierOf(v);
      out.push(byWindows ? `# tier: ran in ${tier} window(s)` : `# tier: last executed in epoch ${tier}`);
    }
    out.push(name);
  }
  return out.join("\n") + "\n";
}
