/* LAB ONLY: put the record walkers of N members or more into their own text section(s). */
import { mangleRecordGcFree, mangleRecordRelease, mangleRecordTrace } from "./mangle.js";
import type { IrModule } from "../ir/nodes.js";

const ARM: "a" | "b" = "b";
const MIN = { da: 4, dc: 5, td: 10 } as const;
const TEARDOWN_MIN = 8;
const walkers = new Set<string>();

export function labWsecReset(): void {
  walkers.clear();
}

export function labWalker(name: string, members: number | undefined, fam: keyof typeof MIN): void {
  if (members !== undefined && members >= MIN[fam]) walkers.add(name);
}

function sections(mod: IrModule): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of walkers) out.set(n, ".sc_walk");
  const down = ARM === "a" ? ".sc_walk" : ".sc_walkt";
  for (const rec of mod.records ?? []) {
    if (rec.fields.length < TEARDOWN_MIN) continue;
    for (const n of [mangleRecordRelease(rec.id), mangleRecordTrace(rec.id), mangleRecordGcFree(rec.id)]) out.set(n, down);
  }
  return out;
}

export function labWsecC(mod: IrModule, blocks: string[]): string[] {
  const map = sections(mod);
  const def = /^(?:__attribute__\(\(cold, noinline\)\) )?(?:static )?[A-Za-z_][^;={}()\n]*?\b(sc_(?:da|dc|td|rrelease|rtrace|rgcfree)_\w+)\([^;{}\n]*\) \{/gm;
  let n = 0;
  const out = blocks.map((b) => b.replace(def, (line: string, name: string) => {
    const s = map.get(name);
    if (s === undefined) return line;
    n++;
    return `__attribute__((section("${s}"))) ${line}`;
  }));
  if (n > 0) process.stderr.write(`LABWSEC c arm=${ARM} placed=${n} wanted=${map.size}\n`);
  return out;
}

export function labWsecLl(mod: IrModule, blocks: string[]): string[] {
  const map = sections(mod);
  const def = /^(define [^\n]*?@(sc_(?:da|dc|td|rrelease|rtrace|rgcfree)_\w+)\([^\n]*?)( \{)/gm;
  let n = 0;
  const out = blocks.map((b) => b.replace(def, (line: string, head: string, name: string, brace: string) => {
    const s = map.get(name);
    if (s === undefined) return line;
    n++;
    return `${head} section "${s}"${brace}`;
  }));
  process.stderr.write(`LABWSEC ll arm=${ARM} placed=${n} wanted=${map.size}\n`);
  return out;
}
