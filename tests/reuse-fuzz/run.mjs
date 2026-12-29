// Runs the generated programs and compares them with Node, byte by byte per seed.
//
//   node run.mjs --standin --from 0 --count 1000
//       Power control, Node only: the "reference" stand-in must equal the plain program on every seed, and every mutant must differ on some seed.
//   node run.mjs --cli <scriptc main.js> --from 0 --count 250 [--backends c,llvm] [--pass-env K=V] [--report-env K=V]
//       Compiled. Without --pass-env: the seeds where the compiler differs from Node. With it: seeds that agree with the variable unset are built
//       again with it set, and only those differences are the pass's. --report-env counts the seeds where the pass says a loop qualifies.
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { genProgram, MUTANTS, SHAPES_FROM, usesEngine, usesTs } from "./gen.mjs";
import { GATE } from "./shapes.mjs";

const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? dflt : argv[i + 1];
};
const from = Number(opt("from", 0));
const count = Number(opt("count", 200));
const batchSize = Number(opt("batch", 40));
const work = path.resolve(opt("out", "reuse-fuzz-out"));
const cli = opt("cli", null);
const backends = opt("backends", "c,llvm").split(",");
const envPair = (s) => (s ? { [s.slice(0, s.indexOf("="))]: s.slice(s.indexOf("=") + 1) } : null);
const passEnv = envPair(opt("pass-env", null));
const baseEnv = envPair(opt("base-env", null)) ?? {};
const reportEnv = envPair(opt("report-env", null));

mkdirSync(work, { recursive: true });
writeFileSync(path.join(work, "package.json"), '{"type":"commonjs"}\n');

const sh = (cmd, args, env, timeout) =>
  new Promise((resolve) => {
    execFile(cmd, args, { env: { ...process.env, ...env }, timeout, maxBuffer: 1 << 28, cwd: work }, (err, stdout, stderr) =>
      resolve({ ok: !err, code: err ? (err.signal ?? err.code) : 0, stdout, stderr }),
    );
  });

let files = 0;
const write = (seeds, ts, mode) => {
  const file = path.join(work, `p${files++}.${ts ? "ts" : "cjs"}`);
  const p = genProgram(seeds, { ts, mode });
  seeds.forEach((s, i) => tagsOf.set(s, p.tags[i]));
  writeFileSync(file, p.code);
  return file;
};
const bySeed = (out) => {
  const m = new Map();
  for (const line of out.split("\n")) {
    if (line === "") continue;
    const seed = Number(line.slice(0, line.indexOf(" ")));
    (m.get(seed) ?? m.set(seed, []).get(seed)).push(line);
  }
  return m;
};
const complete = (lines) => lines !== undefined && lines.some((l) => / eff | case threw /.test(l));
const firstDiff = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return `node ${JSON.stringify((a[i] ?? "").slice(0, 160))} got ${JSON.stringify((b[i] ?? "").slice(0, 160))}`;
  return "same";
};

async function pool(jobs, n) {
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < jobs.length) await jobs[next++]();
  }));
}

const all = Array.from({ length: count }, (_, i) => from + i);
const batches = [];
// cases that link the eval engine share programs of their own: one of them links it into every case of its file
for (const ts of [false, true]) {
  for (const engine of [false, true]) {
    const seeds = all.filter((s) => usesTs(s) === ts && usesEngine(s) === engine);
    for (let i = 0; i < seeds.length; i += batchSize) batches.push({ ts, seeds: seeds.slice(i, i + batchSize) });
  }
}

const expected = new Map();
const totals = [0, 0, 0];
const hits = new Set();
const fired = new Set();
const realHits = new Map();
const looked = new Set();
const built = new Set();
const tagsOf = new Map();
const misses = new Map();
async function nodeRun({ ts, seeds }, mode) {
  const r = await sh(process.execPath, [write(seeds, ts, mode)], {}, 120_000);
  if (!r.ok) throw new Error(`node failed (${mode ?? "plain"}, seeds ${seeds[0]}..): ${r.stderr.slice(0, 2000)}`);
  if (mode === "reference") for (const m of r.stderr.matchAll(/^HIT (\d+)$/gm)) hits.add(Number(m[1]));
  return bySeed(r.stdout);
}

async function standin() {
  const caught = new Map(["reference", ...MUTANTS].map((m) => [m, []]));
  await pool(batches.map((b) => async () => {
    const plain = await nodeRun(b, null);
    for (const mode of caught.keys()) {
      const got = await nodeRun(b, mode);
      for (const s of b.seeds) {
        const d = firstDiff(plain.get(s) ?? [], got.get(s) ?? []);
        if (d !== "same") caught.get(mode).push({ seed: s, d });
      }
    }
  }), availableParallelism());
  let bad = 0;
  for (const [mode, list] of caught) {
    list.sort((a, b) => a.seed - b.seed);
    console.log(`STANDIN ${mode}: ${list.length} of ${count} seeds differ; first ${list.slice(0, 8).map((x) => x.seed).join(" ")}`);
    if (mode === "reference") {
      bad += list.length;
      for (const x of list.slice(0, 10)) console.log(`  REFERENCE DIFFERS seed ${x.seed}: ${x.d}`);
    } else if (list.length === 0) bad++;
  }
  process.exit(bad === 0 ? 0 : 1);
}

/* What the run really reached, per tag, and why it is red when it reached too little. Counted over the seeds whose pass-on program ran. */
function coverage() {
  const by = new Map();
  for (const s of all) for (const t of tagsOf.get(s) ?? []) (by.get(t) ?? by.set(t, []).get(t)).push(s);
  const count3 = (l) => [l.filter((s) => built.has(s)).length, l.filter((s) => looked.has(s)).length, l.filter((s) => realHits.has(s)).length];
  console.log("COVERAGE tag | seeds | built and run | with a lookup | with a real hit");
  for (const [t, l] of [...by].sort()) console.log(`  COVER ${t} | ${l.length} | ${count3(l).join(" | ")}`);
  const red = [];
  for (const [t, l] of by) if (count3(l)[0] === 0) red.push(`${t}: refused or unrun in every one of its ${l.length} seeds`);
  if (from >= SHAPES_FROM) {
    for (const [t, mode, min] of GATE) {
      const got = count3(by.get(t) ?? [])[mode === "hit" ? 2 : 1];
      if (got < min) red.push(`${t}: ${got} seeds with a ${mode === "hit" ? "real hit" : "lookup"}, ${min} needed`);
    }
  }
  console.log(`GATE ${red.length === 0 ? "GREEN" : `RED, ${red.length} lines`}`);
  for (const line of red) console.log(`  GATE ${line}`);
  return red;
}

/** Builds and runs `seeds`; calls differ(seed, reason) for every seed unlike Node, refused(seed, reason) for every seed that does not build. */
async function compiled({ ts, seeds }, backend, env, differ, refused) {
  if (seeds.length === 0) return;
  const file = write(seeds, ts, null);
  const bin = file.replace(/\.\w+$/, `-${backend}.bin`);
  const t0 = Date.now();
  const b = await sh(process.execPath, ["--max-old-space-size=8192", cli, "build", file, "-o", bin, "--backend", backend], env, 900_000);
  if (b.ok) for (const m of `${b.stdout}\n${b.stderr}`.matchAll(/CALLREUSE qualifies .*? in [^ ]*?(?:run|inner|f)_(\d+)[^ ]* ->/g)) fired.add(Number(m[1]));
  if (b.ok) for (const m of `${b.stdout}\n${b.stderr}`.matchAll(/CALLREUSE miss [^\n]*? in [^ ]*?run_\d+ -> [^\n]*?: ([^\n]+)/g)) misses.set(m[1], (misses.get(m[1]) ?? 0) + 1);
  console.error(`build ${path.basename(file)} ${backend} seeds ${seeds.length} (${seeds[0]}..) ${b.ok ? "ok" : "FAILED"} ${Math.round((Date.now() - t0) / 1000)} s ${JSON.stringify(env)}`);
  if (!b.ok) {
    if (seeds.length === 1) {
      const out = `${b.stderr}\n${b.stdout}`;
      refused(seeds[0], (out.split("\n").find((l) => /error|refus|SC\d{3,}/i.test(l)) ?? out.trim().split("\n").pop() ?? String(b.code)).slice(0, 240));
      return;
    }
    const half = seeds.length >> 1;
    await compiled({ ts, seeds: seeds.slice(0, half) }, backend, env, differ, refused);
    await compiled({ ts, seeds: seeds.slice(half) }, backend, env, differ, refused);
    return;
  }
  for (const s of seeds) {
    const r = await sh(bin, [String(s + 1)], env, 30_000);
    const st = /callreuse: find=(\d+) hit=(\d+) store=(\d+)/.exec(r.stderr);
    if (st !== null) {
      built.add(s);
      if (Number(st[1]) > 0) looked.add(s);
      for (let k = 0; k < 3; k++) totals[k] += Number(st[k + 1]);
      if (Number(st[2]) > 0) realHits.set(s, (realHits.get(s) ?? 0) + Number(st[2]));
    }
    const got = bySeed(r.stdout).get(s) ?? [];
    const d = firstDiff(expected.get(s), got);
    if (!r.ok && !complete(got)) differ(s, `died (${r.code}) ${r.stderr.trim().split("\n")[0]?.slice(0, 160) ?? ""}; ${d}`);
    else if (d !== "same") differ(s, d);
  }
}

async function main() {
  for (const b of batches) for (const [s, lines] of await nodeRun(b, null)) expected.set(s, lines);
  for (const b of batches) await nodeRun(b, "reference");
  const main = [];
  const only = [];
  const refusals = [];
  const jobs = [];
  for (const backend of backends) {
    for (const b of batches) {
      jobs.push(async () => {
        const skip = new Set();
        await compiled(b, backend, baseEnv, (seed, why) => (skip.add(seed), main.push({ seed, backend, ts: b.ts, why })), (seed, why) => (skip.add(seed), refusals.push({ seed, backend, ts: b.ts, why })));
        if (passEnv === null) return;
        const rest = { ts: b.ts, seeds: b.seeds.filter((s) => !skip.has(s)) };
        await compiled(rest, backend, { ...passEnv, ...reportEnv }, (seed, why) => only.push({ seed, backend, ts: b.ts, why }), (seed, why) => only.push({ seed, backend, ts: b.ts, why: `does not build with the pass: ${why}` }));
      });
    }
  }
  await pool(jobs, Math.max(1, availableParallelism() >> 1));

  const reason = (x) => `seed ${x.seed} ${x.ts ? "ts" : "js"} ${x.backend}: ${x.why}`;
  const uniq = (l) => new Set(l.map((x) => x.seed)).size;
  console.log(`SEEDS ${from}..${from + count - 1}, backends ${backends.join(",")}`);
  console.log(`REFUSED ${uniq(refusals)} seeds`);
  for (const x of refusals.slice(0, 60)) console.log(`  ${reason(x)}`);
  console.log(`MAIN DIFFERS ${uniq(main)} seeds (the variable unset)`);
  for (const x of main.slice(0, 200)) console.log(`  ${reason(x)}`);
  if (passEnv !== null) {
    // a difference in what the program prints and a build that fails are told apart: only the first says the pass answered wrong
    const wrong = only.filter((x) => !x.why.startsWith("does not build"));
    const unbuilt = only.filter((x) => x.why.startsWith("does not build"));
    console.log(`PASS ONLY ${uniq(wrong)} seeds print something else (${JSON.stringify(passEnv)})`);
    for (const x of wrong.slice(0, 200)) console.log(`  ${reason(x)}`);
    console.log(`BUILD FAILS WITH THE PASS ${uniq(unbuilt)} seeds`);
    for (const x of unbuilt.slice(0, 40)) console.log(`  ${reason(x)}`);
    console.log("exit code: 1 when either of the two lines above is not 0; what differs with the pass off never fails the job");
  }
  if (reportEnv !== null) {
    const live = [...fired].filter((s) => hits.has(s));
    console.log(`QUALIFIES in ${fired.size} of ${count} seeds; of those ${live.length} where the JS model of the rule finds a repeat to answer`);
    console.log(`of the qualifying seeds ${[...fired].filter(usesEngine).length} link the eval engine (${[...live].filter(usesEngine).length} with a repeat); seeds that link it: ${all.filter(usesEngine).length}`);
    for (const [why, n] of [...misses].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  MISS ${n} ${why}`);
    console.log(`PASS ONLY among qualifying seeds: ${uniq(only.filter((x) => fired.has(x.seed)))}`);
  }
  if (passEnv !== null) {
    // a shape in which the built program never answered from its cache says nothing about that shape
    const shapes = new Map();
    for (const s of all) for (const t of tagsOf.get(s) ?? []) (shapes.get(t) ?? shapes.set(t, []).get(t)).push(s);
    const bad = new Set([...only, ...refusals].map((x) => x.seed));
    for (const [t, l] of [...shapes].sort()) console.log(`  SHAPE ${t}: seeds ${l.length}, with real hits ${l.filter((s) => realHits.has(s)).length}, pass only ${l.filter((s) => only.some((x) => x.seed === s)).length}, differ or refused with the pass off ${l.filter((s) => main.some((x) => x.seed === s) || bad.has(s)).length}`);
    console.log(`SEEDS WITH REAL HITS ${realHits.size} of ${count}`);
  }
  if (totals[0] !== 0) console.log(`RUNTIME COUNTERS find=${totals[0]} hit=${totals[1]} store=${totals[2]}`);
  const red = passEnv === null ? [] : coverage();
  writeFileSync(path.join(work, "result.json"), JSON.stringify({ from, count, backends, refusals, main, only, fired: [...fired], hits: [...hits], realHits: [...realHits], tags: [...tagsOf], looked: [...looked], built: [...built], gate: red }, null, 1));
  process.exit(only.length !== 0 ? 1 : red.length !== 0 ? 3 : 0);
}

await (argv.includes("--standin") ? standin() : main());
