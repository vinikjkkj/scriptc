// check.mjs <list file> <name=cli.js> ...: each program on Node, then built by each CLI on C and LLVM; prints one line a program.
import { spawnSync } from "node:child_process";
import { readFileSync, cpSync, statSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
const [list, ...clis] = process.argv.slice(2);
const root = join(process.env.RUNNER_TEMP ?? "/tmp", "relcheck");
const work = join(root, "corpus");
mkdirSync(work, { recursive: true });
cpSync("tests/fixtures", join(root, "fixtures"), { recursive: true });
mkdirSync(join(work, "tests"), { recursive: true });
cpSync("tests/fixtures", join(work, "tests", "fixtures"), { recursive: true });
writeFileSync(join(work, "package.json"), '{ "type": "module" }\n');
const run = (cmd, args, env = {}) => spawnSync(cmd, args, { cwd: work, encoding: "utf8", timeout: 600_000, env: { ...process.env, ...env } });
for (const src of readFileSync(list, "utf8").split("\n").map((l) => l.trim()).filter(Boolean)) {
  let file = join(work, basename(src));
  cpSync(src, file, { recursive: true });
  if (statSync(file).isDirectory()) file = ["main.ts", "main.cjs", "main.mjs", "main.js"].map((m) => join(file, m)).find((m) => existsSync(m));
  const node = run(process.execPath, ["--experimental-transform-types", "--no-warnings", file], {});
  const cells = [`node=${node.status}:${JSON.stringify(node.stdout.slice(0, 120))}${node.status === 0 ? "" : " " + JSON.stringify(node.stderr.slice(0, 300))}`];
  for (const spec of clis) {
    const [name, cli] = spec.split("=");
    for (const backend of ["c", "llvm"]) {
      const bin = join(work, `${basename(src)}.${name}.${backend}${process.platform === "win32" ? ".exe" : ""}`);
      const b = run(process.execPath, [cli, "build", file, "--backend", backend, "-o", bin]);
      if (b.status !== 0) {
        cells.push(`${name}/${backend}=REFUSED(${[...new Set((b.stderr + b.stdout).match(/SC\d{4}/g) ?? ["?"])].join(",")})`);
        continue;
      }
      const r = run(bin, []);
      const same = r.status === node.status && r.stdout === node.stdout;
      cells.push(`${name}/${backend}=${same ? "SAME" : `DIFF(${r.status}:${JSON.stringify(r.stdout.slice(0, 120))})`}`);
      const t = /sort ms \d+/.exec(r.stderr);
      if (t) cells.push(`${name}/${backend} ${t[0]}`);
    }
  }
  console.log(`ROW ${basename(src)} | ${cells.join(" | ")}`);
}
