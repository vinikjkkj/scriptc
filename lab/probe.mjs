// LAB (ram10): which pages of the two residency fixtures are mapped, run from the disk filesystem and from tmpfs
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, openSync, readSync, closeSync, readFileSync, writeFileSync, chmodSync, unlinkSync } from "node:fs";
const cli = "packages/cli/dist/main.js", dir = `${process.cwd()}/probe-out`, shm = "/dev/shm/p";
mkdirSync(dir, { recursive: true }); mkdirSync(shm, { recursive: true });
let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
const lines = [], names = [], hot = [];
for (let i = 0; i < 40; i++) { let lit = ""; for (let k = 0; k < 9000; k++) lit += "abcdefghij"[rnd() % 10]; names.push("f" + i); if (i % 2) hot.push("f" + i); lines.push(`function f${i}(): number { return "${lit}".length; }`); }
lines.push("let total = 0;", `const fns = [${names.join(",")}];`, "for (let i = process.argv.length > 99 ? 0 : 1; i < fns.length; i += 2) total += fns[i]!();", "console.log(total);", 'setTimeout(() => { console.log("done"); }, 4000);');
writeFileSync(`${dir}/app.ts`, lines.join("\n") + "\n");
writeFileSync(`${dir}/order.txt`, hot.map((h) => `sc_f_${h}`).join("\n") + "\nsc_f__x25_main\nsc_f__x25_init_0\n");
const build = (entry, out, extra) => { const r = spawnSync(process.execPath, [cli, "build", entry, "--backend", "llvm", ...extra, "-o", out], { encoding: "utf8" }); if (r.status !== 0) { console.log(r.stderr); process.exit(1); } };
build(`${dir}/app.ts`, `${dir}/plain`, []); build(`${dir}/app.ts`, `${dir}/ord`, ["--layout-order", `${dir}/order.txt`]);
const lits = (bin) => execFileSync("nm", ["-n", "-S", "-t", "d", bin], { encoding: "utf8" }).split("\n").map((l) => l.split(" ")).filter((p) => p.length === 4 && /^sc_lit_\d+$/.test(p[3]) && Number(p[1]) >= 9000).map((p) => ({ at: Number(p[0]), n: Number(p[1]), hot: Number(p[3].slice(7)) % 2 === 1 }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function residency(bin) {
  const ls = lits(bin), first = ls[0].at, end = ls.at(-1).at + ls.at(-1).n;
  const child = spawn(bin, [], { stdio: "ignore", env: { ...process.env, SCR_IDLE_ROM: "0" } });
  await sleep(1500);
  const head = readFileSync(`/proc/${child.pid}/maps`, "utf8").split("\n").map((l) => /^([0-9a-f]+)-[0-9a-f]+ \S+ 0+ \S+ \S+\s+(.*)$/.exec(l)).find((m) => m && m[2].endsWith(bin.split("/").pop()));
  const base = parseInt(head[1], 16), bias = first >= base ? 0 : base;
  const fd = openSync(`/proc/${child.pid}/pagemap`, "r"), buf = Buffer.alloc(8);
  let map = "", resident = 0, pages = 0;
  for (let va = Math.floor((bias + first) / 4096) * 4096; va < bias + end; va += 4096) {
    readSync(fd, buf, 0, 8, (va / 4096) * 8);
    const on = (buf.readBigUInt64LE(0) >> 63n) & 1n; pages++;
    const own = ls.filter((l) => bias + l.at < va + 4096 && bias + l.at + l.n > va);
    const tag = own.some((l) => l.hot) ? "H" : own.length ? "c" : "-";
    if (va % 65536 === 0) map += "|";
    if (on) { resident++; map += tag.toUpperCase(); } else map += tag === "H" ? "h" : ".";
  }
  closeSync(fd); child.kill("SIGTERM");
  return `resident=${resident} pages=${pages} ${map}`;
}
// H hot resident, C cold-only resident, h hot not resident, . other not resident; | a 64 KiB boundary
for (let rep = 0; rep < 6; rep++)
  for (const [where, to] of [["disk", `${dir}/r${rep}`], ["shm", `${shm}/r${rep}`]])
    for (const arm of ["ord", "plain"]) {
      const bin = `${to}-${arm}`; copyFileSync(`${dir}/${arm}`, bin); chmodSync(bin, 0o755);
      console.log(`LIT rep=${rep} ${where} ${arm} ${await residency(bin)}`);
      unlinkSync(bin);
    }
// the text drop: the fixture of the test today, and one that runs much more before its first idle
build("tests/fixtures/text-drop/wide.ts", `${dir}/wide`, []); build("lab/big.ts", `${dir}/big`, []);
for (let rep = 0; rep < 6; rep++)
  for (const [where, to] of [["disk", `${dir}/t${rep}`], ["shm", `${shm}/t${rep}`]])
    for (const name of ["wide", "big"]) {
      const bin = `${to}-${name}`; copyFileSync(`${dir}/${name}`, bin); chmodSync(bin, 0o755);
      const r = spawnSync(bin, [], { encoding: "utf8", env: { ...process.env, SCR_TEXT_DROP_STAT: "1" } });
      console.log(`DROP rep=${rep} ${where} ${name} rc=${r.status} ${r.stderr.split("\n").filter((l) => l.startsWith("[textdrop]")).map((l) => /exeTextKiB (\d+->\d+)/.exec(l)?.[1]).join(" ")}`);
      unlinkSync(bin);
    }
