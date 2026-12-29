/** lab: what differs between the link gate's two programs on ELF. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { compile } from "@scriptc/compiler";

const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, target: "es2022", module: "nodenext", types: ["node"], esModuleInterop: true } });
const cases = { none: 'console.log("gate");\n', unused: 'import Database from "better-sqlite3";\nconsole.log("gate");\n' };
const sh = (cmd: string, args: string[]): string => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28 });

test.runIf(process.platform === "linux")("gate dump", async () => {
  const work = mkdtempSync(join(tmpdir(), "gate-"));
  for (const sanitize of [false, true]) {
    for (const [layout, dirs] of [["test", { none: "gate-none", unused: "gate-unused" }], ["equal", { none: "gate-aaaa", unused: "gate-bbbb" }], ["swap", { none: "gate-unused", unused: "gate-none" }]] as const) {
      const bins: Record<string, string> = {};
      for (const [name, src] of Object.entries(cases)) {
        const dir = join(work, `${sanitize}-${layout}`, dirs[name as keyof typeof cases]);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
        writeFileSync(join(dir, "main.ts"), src);
        const built = await compile(join(dir, "main.ts"), { outPath: join(dir, "program"), outDir: dir, backend: "c", sanitize });
        if (!built.ok) throw new Error(JSON.stringify(built.diagnostics));
        bins[name] = built.binaryPath!;
      }
      const tag = `GATE san=${sanitize} ${layout}`;
      console.log(`${tag} size none=${readFileSync(bins["none"]!).length} unused=${readFileSync(bins["unused"]!).length}`);
      const sections = (b: string): Map<string, string> =>
        new Map([...sh("readelf", ["-SW", b]).matchAll(/^\s*\[\s*\d+\]\s+(\S+)\s+\S+\s+[0-9a-f]+\s+[0-9a-f]+\s+([0-9a-f]+)/gm)].map((m) => [m[1]!, m[2]!]));
      const a = sections(bins["none"]!), b = sections(bins["unused"]!);
      for (const k of new Set([...a.keys(), ...b.keys()])) if (a.get(k) !== b.get(k)) console.log(`${tag} section ${k} none=0x${a.get(k)} unused=0x${b.get(k)}`);
      const symbols = (bin: string): string[] => sh("nm", ["--defined-only", bin]).split("\n").map((l) => l.split(" ").slice(2).join(" ")).filter((s) => s !== "").sort();
      const x = symbols(bins["none"]!), y = symbols(bins["unused"]!);
      const only = (p: string[], q: string[]): string[] => p.filter((s) => !q.includes(s));
      console.log(`${tag} symbols none=${x.length} unused=${y.length} onlyNone=${only(x, y).slice(0, 8).join(",")} onlyUnused=${only(y, x).slice(0, 8).join(",")}`);
      console.log(`${tag} engine none=${x.filter((s) => /sqlite/i.test(s)).join(",")} unused=${y.filter((s) => /sqlite/i.test(s)).join(",")}`);
      for (const n of ["none", "unused"]) {
        const hits = readFileSync(bins[n]!, "latin1").split(join(work, `${sanitize}-${layout}`)).length - 1;
        console.log(`${tag} ${n}: build path occurs ${hits} times`);
      }
    }
  }
}, 900_000);
