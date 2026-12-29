// lab: each program on Node and built by scriptc (C, LLVM, and LLVM sanitized on Linux), run many times alone and many at once; counts of each distinct output line.
import { spawn, spawnSync } from "node:child_process";
import { resolve, basename } from "node:path";
import { mkdirSync, readdirSync } from "node:fs";
const win = process.platform === "win32";
const cli = resolve("packages/cli/dist/main.js");
const out = resolve(".flk");
mkdirSync(out, { recursive: true });
const serial = 20, parallel = 160, wide = 12;
const programs = [
  ...["16812", "16813", "2698", "24805", "24806"].flatMap((n) => {
    const row = readdirSync("tests/corpus").find((f) => f.startsWith(n + "-"));
    const ext = row.slice(row.lastIndexOf("."));
    return [`tests/corpus/${row}`, `tests/lab-run/n${n}${ext}`, `tests/lab-run/s${n}${ext}`, `tests/lab-run/t${n}${ext}`].map((file) => ({ file }));
  }),
];
const run = (cmd) => new Promise((done) => {
  const p = spawn(cmd[0], cmd.slice(1), { timeout: 120000 });
  let o = "";
  p.stdout.on("data", (d) => { o += d; });
  p.stderr.on("data", () => {});
  p.on("close", (code, sig) => done({ o, code: code ?? sig }));
});
for (const prog of programs) {
  const name = basename(prog.file, ".ts").slice(0, 12);
  const arms = [["node", [process.execPath, prog.file]]];
  for (const [arm, flags] of [["c", ["--backend", "c"]], ["llvm", ["--backend", "llvm"]]]) {
    const exe = resolve(out, `${name}-${arm}${win ? ".exe" : ""}`);
    const b = spawnSync(process.execPath, [cli, "build", prog.file, ...flags, "-o", exe], { encoding: "utf8" });
    if (b.status !== 0) { console.log(`BUILDFAIL ${name} ${arm} ${(b.stderr + b.stdout).slice(-600)}`); process.exitCode = 1; continue; }
    arms.push([arm, [exe]]);
  }
  let reference;
  for (const [arm, cmd] of arms) for (const [mode, total, width] of [["alone", serial, 1], ["loaded", parallel, wide]]) {
    const seen = new Map();
    let next = 0;
    await Promise.all(Array.from({ length: width }, async () => {
      while (next++ < total) {
        const r = await run(cmd);
        const lines = r.o.replace(/\r/g, "").split("\n");
        reference ??= lines;
        const at = lines.findIndex((l, i) => l !== reference[i]);
        let key = at < 0 && lines.length === reference.length ? "as node's first" : `line ${at}: ${(lines[at] ?? "").slice(0, 110)} (node first: ${(reference[at] ?? "").slice(0, 80)})`;
        if (r.code !== 0) key = `exit ${r.code} ${key}`;
        seen.set(key, (seen.get(key) || 0) + 1);
      }
    }));
    for (const [k, v] of seen) console.log(`LOOP ${process.platform} ${name} ${arm} ${mode} ${v}/${total} :: ${k}`);
  }
}
