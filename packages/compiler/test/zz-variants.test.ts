import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { compile } from "../src/index.js";

const HEAD = [
  `interface Snapshot { userJid: string; participants: readonly string[]; updatedAtMs: number; }`,
  `interface Stored extends Snapshot { expiresAtMs: number; }`,
  `const records = new Map<string, Stored>();`,
  `function readLive(jid: string): Snapshot | null {`,
  `  const record = records.get(jid);`,
  `  if (!record) return null;`,
  `  return record;`,
  `}`,
  `function poke(value: unknown): void { (value as Record<string, unknown>)["updatedAtMs"] = 7; }`,
  `records.set("g", { userJid: "g", participants: ["a"], updatedAtMs: 1, expiresAtMs: 2 });`,
];
const CAST = `records.set("h", JSON.parse('{"userJid":"h","participants":[],"updatedAtMs":1,"expiresAtMs":2}') as Stored);`;
const UPSERT = `function upsert(s: Snapshot): void { records.set(s.userJid, { ...s, expiresAtMs: s.updatedAtMs + 1 }); }\nupsert({ userJid: "u", participants: [], updatedAtMs: 1 });`;
const VARIANTS: Record<string, string[]> = {
  topCast: [CAST, `const one = readLive("g");`, `if (one) poke(one);`],
  fnCast: [CAST, `function main(): void { const one = readLive("g"); if (one) poke(one); }`, `main();`],
  fnSpread: [UPSERT, `function main(): void { const one = readLive("g"); if (one) poke(one); }`, `main();`],
  fnArray: [CAST, `function main(): void { const one = readLive("g"); if (one) poke([one]); }`, `main();`],
  otherSpread: [CAST, UPSERT, `function main(): void { const one = readLive("g"); console.log(one?.userJid); }`, `main();`],
};

test("which variant converts through the dynamic form", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-var-"));
  for (const [name, lines] of Object.entries(VARIANTS)) {
    const src = join(dir, `${name}.ts`);
    await writeFile(src, [...HEAD, ...lines, ""].join("\n"), "utf8");
    const res = await compile(src, { outPath: join(dir, name), outDir: dir, backend: "c", emitOnly: true });
    if (!res.ok) {
      console.log(`VAR ${name} FAILED ${res.diagnostics[0]?.message ?? "?"}`);
      continue;
    }
    const tu = await readFile(res.cPath, "utf8");
    const at = tu.search(/^[^\n;]*\bsc_\w*readLive\w*\([^;\n]*\) \{/m);
    const body = tu.slice(at, tu.indexOf("\n}\n", at));
    console.log(`VAR ${name} narrow=${String(body.includes("view_narrow"))} dc=${String(/\bsc_(dc|td)_/.test(body))} rsm=${String(/\bsc_rsm_\w+_view\b/.test(body))}`);
  }
}, 600_000);
