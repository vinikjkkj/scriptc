// zapo's own tests, compiled: each test file is a program. Per file: Node's counts, the build, the binary's counts.
import { execFile } from "node:child_process";
import { readdirSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const [tree, cli, out, shard, shards, backend] = [process.argv[2], process.argv[3], process.argv[4], Number(process.argv[5]), Number(process.argv[6]), process.argv[7]];
const extra = process.argv.slice(8);
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".test.ts") && !e.name.endsWith(".flow.test.ts") ? [join(d, e.name)] : []));
const all = walk(join(tree, "src")).map((f) => relative(tree, f)).sort().filter((f) => f.endsWith("memory-providers.test.ts"));
const mine = all.filter((_, i) => i % shards === shard - 1);
if (shard === 1) mine.push(...["ok", "wrong", "noran"].map((n) => `src/__lab_controls__/__tests__/${n}.control.ts`));
const run = (cmd, args, ms) =>
  new Promise((done) => {
    const t0 = Date.now();
    execFile(cmd, args, { cwd: tree, timeout: ms, maxBuffer: 64 << 20, killSignal: "SIGKILL" }, (err, stdout, stderr) =>
      done({ code: err ? (err.killed ? "timeout" : (err.code ?? err.signal)) : 0, out: stdout, err: stderr, s: (Date.now() - t0) / 1000 }));
  });
const counts = (text) => Object.fromEntries([...text.matchAll(/^(?:ℹ|#) (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/gm)].map((m) => [m[1], Number(m[2])]));
const names = (text) => [...text.matchAll(/^\s*✖ (.*?)(?: \([\d.]+ms\))?$/gm)].map((m) => m[1]).filter((n) => n !== "failing tests:").slice(0, 8);

mkdirSync(join(out, "logs"), { recursive: true });
async function one(file, i) {
  const id = file.replaceAll("/", "__");
  const node = await run(process.execPath, ["--import", "tsx", "--test", "--test-reporter=spec", file], 300_000);
  const bin = join(out, `bin-${i}`);
  const build = await run(process.execPath, ["--max-old-space-size=12288", cli, "build", file, ...extra, "--backend", backend, "-o", bin], 3_600_000);
  const r = { file, node: { code: node.code, ...counts(node.out) }, build: { code: build.code, s: Math.round(build.s) } };
  writeFileSync(join(out, "logs", `${id}.build.txt`), build.out + build.err);
  for (const l of new Set((build.out + build.err).split("\n").filter((x) => x.startsWith("LABSPREAD")))) console.log(l.slice(0, 3000));
  if (build.code !== 0) {
    r.build.errors = [...(build.out + build.err).matchAll(/error (SC\d+): (.*)/g)].map((m) => `${m[1]} ${m[2].slice(0, 200)}`);
    r.build.at = [...(build.out + build.err).matchAll(/^(.*?):(\d+):\d+ - error (SC\d+)/gm)].map((m) => `${m[1].replace(tree + "/", "").replace(/^.*\/provenance\/[0-9a-f]+\//, "prov:")}:${m[2]}`);
    if (r.build.errors.length === 0) r.build.head = (build.out + build.err).split("\n").filter((l) => /Error|error/.test(l)).slice(0, 6).join(" | ").slice(0, 900);
    if (r.build.errors.length === 0) r.build.tail = (build.out + build.err).trim().split("\n").slice(-6).join(" | ").slice(0, 600);
    r.verdict = "NOBUILD";
  } else {
    const bin_ = await run(bin, [], 300_000);
    r.run = { code: bin_.code, ...counts(bin_.out), failing: names(bin_.out) };
    writeFileSync(join(out, "logs", `${id}.run.txt`), bin_.out + "\n--- stderr\n" + bin_.err + "\n--- node\n" + node.out + node.err);
    // red unless every case Node ran also ran here, with the same outcomes: a file whose cases never ran is red, not absent
    const same = ["tests", "pass", "fail", "cancelled", "skipped", "todo"].every((k) => r.run[k] === r.node[k]);
    r.verdict = !(r.node.tests > 0) ? "NO-ORACLE" : same && bin_.code === node.code ? "PASS" : "DIFF";
    if (r.verdict === "DIFF") r.run.stderr = bin_.err.slice(0, 500);
  }
  console.log(JSON.stringify(r));
  return r;
}
const results = [];
let next = 0;
await Promise.all([0].map(async () => { while (next < mine.length) { const i = next++; results.push(await one(mine[i], i)); } }));
writeFileSync(join(out, `results-${shard}.json`), JSON.stringify(results));
