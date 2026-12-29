// lab: each program on Node and built by scriptc (C, LLVM, and LLVM sanitized on Linux), run many times alone and many at once; counts of each distinct output line.
import { spawn, spawnSync } from "node:child_process";
import { resolve, basename } from "node:path";
import { mkdirSync } from "node:fs";
const win = process.platform === "win32";
const cli = resolve("packages/cli/dist/main.js");
const out = resolve(".flk");
mkdirSync(out, { recursive: true });
const serial = 50, parallel = 800, wide = 12;
const programs = [
  { file: "tests/corpus/26736-http-server-pipelined-requests-run-as-they-arrive.ts", line: /drops the socket/ },
  { file: "tests/lab-run/n26736.ts", line: /drops the socket/ },
  { file: "tests/lab-run/p26736-probe.ts", line: /ORDER/ },
  { file: "tests/lab-run/p26736-stall.ts", line: /ORDER/ },
  { file: "tests/corpus/27714-http-keep-alive-reuse-survives-server-closes-and-destroy.ts", line: /fin/ },
  { file: "tests/lab-run/n27714.ts", line: /fin/ },
];
const run = (cmd) => new Promise((done) => {
  const p = spawn(cmd[0], cmd.slice(1), { timeout: 120000 });
  let o = "";
  p.stdout.on("data", (d) => { o += d; });
  p.stderr.on("data", () => {});
  p.on("close", (code, sig) => done({ o, code: code ?? sig }));
});
// the first run of this lane ran out of its hour on Linux before 27714
for (const prog of programs.filter((p) => win ? false : p.file.includes("27714"))) {
  const name = basename(prog.file, ".ts").slice(0, 12);
  const arms = [["node", [process.execPath, prog.file]]];
  for (const [arm, flags] of [["c", ["--backend", "c"]], ["llvm", ["--backend", "llvm"]], ...(win ? [] : [["llvm-san", ["--backend", "llvm", "--sanitize"]]])]) {
    const exe = resolve(out, `${name}-${arm}${win ? ".exe" : ""}`);
    const b = spawnSync(process.execPath, [cli, "build", prog.file, ...flags, "-o", exe], { encoding: "utf8" });
    if (b.status !== 0) { console.log(`BUILDFAIL ${name} ${arm} ${(b.stderr + b.stdout).slice(-600)}`); process.exitCode = 1; continue; }
    arms.push([arm, [exe]]);
  }
  for (const [arm, cmd] of arms) for (const [mode, total, width] of [["alone", serial, 1], ["loaded", parallel, wide]]) {
    const seen = new Map();
    let next = 0;
    await Promise.all(Array.from({ length: width }, async () => {
      while (next++ < total) {
        const r = await run(cmd);
        // the probe prints times after "|": the order is what is counted
        let key = r.o.split("\n").filter((l) => prog.line.test(l)).map((l) => (l.startsWith("ORDER") ? l.split(" | ")[0] : l.trim().slice(0, 110))).join(" / ");
        if (r.code !== 0) key = `exit ${r.code} ${key}`;
        seen.set(key, (seen.get(key) || 0) + 1);
      }
    }));
    for (const [k, v] of seen) console.log(`LOOP ${process.platform} ${name} ${arm} ${mode} ${v}/${total} :: ${k}`);
  }
}
