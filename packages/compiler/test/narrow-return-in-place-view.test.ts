/* `return record` as a narrower type must hand the stored record on as an IN-PLACE view, on both backends, also when the narrower
 * type crosses into a dynamic slot somewhere in the program. The fallback (box the record and read it back with a checked cast)
 * prints the same output, since it is the same object, and costs a conversion on every call: only the emitted code shows which. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile } from "../src/index.js";

const PROGRAM = [
  `interface Snapshot { userJid: string; participants: readonly string[]; updatedAtMs: number; }`,
  `interface Stored extends Snapshot { expiresAtMs: number; }`,
  `const records = new Map<string, Stored>();`,
  `function readLive(jid: string): Snapshot | null {`,
  `  const record = records.get(jid);`,
  `  if (!record) return null;`,
  `  return record;`,
  `}`,
  `function poke(value: unknown): void {`,
  `  (value as Record<string, unknown>)["updatedAtMs"] = 7;`,
  `}`,
  `records.set("g", { userJid: "g", participants: ["a"], updatedAtMs: 1, expiresAtMs: 2 });`,
  // The spread of the narrow type is what closes the struct view for it elsewhere in the program.
  `function upsert(s: Snapshot): void { records.set(s.userJid, { ...s, expiresAtMs: s.updatedAtMs + 1 }); }`,
  `upsert({ userJid: "u", participants: [], updatedAtMs: 1 });`,
  `function main(): void {`,
  `  const one = readLive("g");`,
  `  if (one) poke(one);`,
  `}`,
  `main();`,
  `console.log(records.get("g")?.updatedAtMs);`,
  ``,
].join("\n");

let dir: string | undefined;
afterAll(async () => {
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
});

/** The body of the one definition whose name contains `part`: from its header to the next closing brace at column 0. */
function body(tu: string, header: RegExp): string {
  const found = [...tu.matchAll(header)];
  expect(found.map((m) => m[0])).toHaveLength(1);
  const at = found[0]!.index;
  return tu.slice(at, tu.indexOf("\n}\n", at));
}

for (const backend of ["c", "llvm"] as const) {
  test(`${backend}: a narrowed return keeps the record and views it in place`, async () => {
    dir ??= await mkdtemp(join(tmpdir(), "scriptc-narrow-"));
    const src = join(dir, `main-${backend}.ts`);
    await writeFile(src, PROGRAM, "utf8");
    const res = await compile(src, { outPath: join(dir, `program-${backend}`), outDir: dir, backend, emitOnly: true });
    if (!res.ok) throw new Error(res.diagnostics[0]?.message ?? "did not compile");
    const tu = await readFile(res.cPath, "utf8");
    const header = (name: string): RegExp =>
      backend === "c" ? new RegExp(`^[^\\n;]*\\bsc_\\w*${name}\\w*\\([^;\\n]*\\) \\{`, "gm") : new RegExp(`^define [^\\n]*@sc_\\w*${name}\\w*\\(`, "gm");
    const read = body(tu, header("readLive"));
    expect(read).not.toMatch(/\bsc_(dc|td)_/);
    const narrow = body(tu, header("view_narrow"));
    expect(read).toContain("view_narrow");
    expect(narrow).toMatch(/\bsc_rsm_\w+_view\b/);
  }, 120_000);
}
