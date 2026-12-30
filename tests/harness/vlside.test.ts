/* Lab only: the five adapter programs that differed from Node with the reuse on, each as Node, pass off and pass on, side by side. */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const corpus = join(repoRoot, "tests/fixtures/vlhostile");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const rows = readdirSync(corpus).filter((r) => /^a(01|04|06|11|12)-/.test(r)).sort();
const lanes = (["c", "llvm"] as const).flatMap((b) => (process.platform === "linux" ? [false, true] : [false]).map((s) => [b, s] as const));

type Out = { stdout: string; stderr: string; status: number | null };
async function native(row: string, backend: "c" | "llvm", sanitize: boolean, reuse: "0" | "1"): Promise<Out> {
  const dir = join(cacheDir, `vlside-${backend}-${sanitize}-${reuse}-${row}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const set: Record<string, string | undefined> = { SCRIPTC_CALLREUSE: reuse, SCRIPTC_RC_AUDIT: sanitize ? "1" : undefined };
  const prev = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  const apply = (v: Record<string, string | undefined>) => {
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) delete process.env[k];
      else process.env[k] = x;
    }
  };
  apply(set);
  try {
    const result = await compile(join(corpus, row, "main.cjs"), { outPath: join(dir, exeName("program")), outDir: dir, backend, sanitize });
    if (!result.ok) return { stdout: "", stderr: result.diagnostics.map((d) => `${d.code}: ${d.message}`).join(" "), status: null };
    return spawnSync(result.binaryPath, [], { encoding: "utf8", timeout: 60_000, env: { ...process.env, SCRIPTC_CALLREUSE_STATS: "1" } });
  } finally {
    apply(prev);
    await rm(dir, { recursive: true, force: true });
  }
}

/* The first line is one token per turn, the second the text the calls wrote: both are judged turn by turn (the text by character). */
function turns(node: string, off: string, on: string) {
  const cut = (s: string, line: number) => {
    const t = s.split("\n")[line] ?? "";
    return line === 0 ? t.split(",") : [...t];
  };
  return [0, 1].map((line) => {
    const [n, f, o] = [cut(node, line), cut(off, line), cut(on, line)];
    let broke = 0;
    let fixed = 0;
    let both = 0;
    for (let i = 0; i < Math.max(n.length, f.length, o.length); i++) {
      if (f[i] === n[i] && o[i] !== n[i]) broke++;
      else if (f[i] !== n[i] && o[i] === n[i]) fixed++;
      else if (f[i] !== n[i]) both++;
    }
    return `line${line + 1}: turns=${n.length} offRightOnWrong=${broke} offWrongOnRight=${fixed} bothWrong=${both}`;
  });
}

describe("vlside", () => {
  test.each(rows.flatMap((r) => lanes.map(([b, s]) => [r, b, s] as const)))("vlside %s %s san=%s", async (row, backend, sanitize) => {
    const node = spawnSync(process.execPath, [join(corpus, row, "main.cjs")], { encoding: "utf8" }).stdout;
    const off = await native(row, backend, sanitize, "0");
    const on = await native(row, backend, sanitize, "1");
    const lane = `SIDE ${row} ${backend} ${sanitize ? "san" : "plain"}`;
    const show = (who: string, o: Out) => `${lane} ${who} status=${o.status}\n${lane} ${who} L1 ${o.stdout.split("\n")[0]?.slice(0, 260)}\n${lane} ${who} L2 ${o.stdout.split("\n")[1]?.slice(0, 200)}\n${o.stderr.split("\n").filter((l) => l !== "").slice(0, 4).map((l) => `${lane} ${who} ERR ${l.slice(0, 700)}`).join("\n")}`;
    console.log([show("node", { stdout: node, stderr: "", status: 0 }), show("off", off), show("on", on), `${lane} on==off ${on.stdout === off.stdout && on.status === off.status}`, ...turns(node, off.stdout, on.stdout).map((l) => `${lane} ${l}`)].join("\n"));
  }, 900_000);
});
