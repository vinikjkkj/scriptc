// LAB (ram10): the text drop on a program that ran much text before its first idle: the runtime's own line, and the text resident seen from outside
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, chmodSync, unlinkSync } from "node:fs";
const cli = "packages/cli/dist/main.js", dir = `${process.cwd()}/probe-out`, shm = "/dev/shm/p";
mkdirSync(dir, { recursive: true }); mkdirSync(shm, { recursive: true });
const r = spawnSync(process.execPath, [cli, "build", "lab/big.ts", "--backend", "c", "-o", `${dir}/big`], { encoding: "utf8" });
if (r.status !== 0) { console.log(r.stdout, r.stderr); process.exit(1); }
const w = spawnSync(process.execPath, [cli, "build", "tests/fixtures/text-drop/wide.ts", "--backend", "c", "-o", `${dir}/wide`], { encoding: "utf8" });
if (w.status !== 0) { console.log(w.stdout, w.stderr); process.exit(1); }
console.log(spawnSync("readelf", ["-lW", `${dir}/wide`], { encoding: "utf8" }).stdout.split("\n").filter((l) => / R E /.test(l)).join(" | "));
// today's fixture, exactly as the test runs it (no other knob), then with the quiet drop off: every drop line whole
for (const [label, extra] of [["as-test", {}], ["no-rom", { SCR_IDLE_ROM: "0" }]])
  for (const [where, at] of [["disk", `${dir}/w`], ["shm", `${shm}/w`]]) {
    copyFileSync(`${dir}/wide`, at); chmodSync(at, 0o755);
    const seen = {};
    for (let rep = 0; rep < 40; rep++) {
      const x = spawnSync(at, [], { encoding: "utf8", env: { ...process.env, SCR_TEXT_DROP_STAT: "1", ...extra } });
      const k = x.stderr.split("\n").filter((l) => l.startsWith("[textdrop]")).map((l) => /exeTextKiB (\d+->\d+)/.exec(l)?.[1]).join(" ") + ` rc=${x.status}`;
      seen[k] = (seen[k] ?? 0) + 1;
    }
    console.log(`WIDE ${label} ${where} ${JSON.stringify(seen)}`);
    unlinkSync(at);
  }
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function run(bin, env) {
  const child = spawn(bin, [], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, SCR_TEXT_DROP_STAT: "1", SCR_IDLE_ROM: "0", ...env } });
  let out = "", err = "";
  child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (err += d));
  const done = new Promise((res) => child.on("exit", res));
  await sleep(1500);
  let text = 0, inExe = false;
  for (const l of readFileSync(`/proc/${child.pid}/smaps`, "utf8").split("\n")) {
    const m = /^[0-9a-f]+-[0-9a-f]+ (\S+) \S+ \S+ \S+\s*(.*)$/.exec(l);
    if (m) inExe = m[1] === "r-xp" && m[2].endsWith(bin.split("/").pop());
    else if (inExe && l.startsWith("Rss:")) text += Number(l.split(/\s+/)[1]);
  }
  const rc = await done;
  return `rc=${rc} outside=${text} lines=${err.split("\n").filter((l) => l.startsWith("[textdrop]")).map((l) => /exeTextKiB (\d+->\d+)/.exec(l)?.[1]).join(" ")} out=${out.length}`;
}
for (let rep = 0; rep < 6; rep++)
  for (const [where, to] of [["disk", `${dir}/t${rep}`], ["shm", `${shm}/t${rep}`]])
    for (const [arm, env] of [["on", {}], ["off", { SCR_TEXT_DROP: "0" }]]) {
      const bin = `${to}-big${arm}`; copyFileSync(`${dir}/big`, bin); chmodSync(bin, 0o755);
      console.log(`DROP rep=${rep} ${where} ${arm} ${await run(bin, env)}`);
      unlinkSync(bin);
    }
