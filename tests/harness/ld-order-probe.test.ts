/* LAB ONLY: link time of a ld --verbose script that names thousands of sections, at REST scale. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

test("ld order probe", () => {
  const dir = mkdtempSync(join(tmpdir(), "ldorder-"));
  const run = (cmd: string, args: string[]) => {
    const start = Date.now();
    const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", maxBuffer: 1 << 28 });
    if (r.status !== 0) console.log("LDFAIL", cmd, args.slice(0, 6).join(" "), r.stderr.slice(0, 800));
    return { out: r.stdout, ms: Date.now() - start };
  };
  const PARTS = 14, PER = 3600;
  const objs: string[] = [];
  for (let p = 0; p < PARTS; p++) {
    let src = "#include <stdio.h>\n";
    for (let i = 0; i < PER; i++) src += `const char d${p}_${i}[] __attribute__((used)) = "literal ${p} ${i}"; __attribute__((noinline)) int f${p}_${i}(int x){ return x * ${i + 3} + ${p}; }\n`;
    if (p === 0) src += "int main(int c, char **v){ return f0_1(c) == 77; }\n";
    else src += "";
    writeFileSync(join(dir, `p${p}.c`), src);
    run("clang", ["-O1", "-ffunction-sections", "-fdata-sections", "-c", `p${p}.c`, "-o", `p${p}.o`]);
    objs.push(`p${p}.o`);
  }
  const link = [...objs, "-Wl,--build-id"];
  const script = run("clang", [...link, "-o", "v", "-Wl,--verbose"]).out.split(/^={20,}$/m)[1] ?? "";
  for (const [nf, nd] of [[1500, 1000], [9500, 5000]] as const) {
    const fns: string[] = [], lits: string[] = [];
    for (let k = 0; k < nf; k++) fns.push(`f${(k * 7) % PARTS}_${(k * 13) % PER}`);
    for (let k = 0; k < nd; k++) lits.push(`d${(k * 5) % PARTS}_${(k * 11) % PER}`);
    let a = script.replace(/^(\s*\.text\s*:[^\n]*\n\s*\{\n)/m, `$1${fns.map((n) => `    *(.text.${n} .text.unlikely.${n} .text.hot.${n} .text.startup.${n})\n`).join("")}`);
    a = a.replace(/^(\s*\.rodata\s*:[^\n]*?\{)/m, `$1\n${lits.map((n) => `    *(.rodata.${n})`).join("\n")}\n`);
    writeFileSync(join(dir, "a.ld"), a);
    for (let rep = 0; rep < 3; rep++) {
      const plain = run("clang", [...link, "-o", "plain"]).ms;
      const scripted = run("clang", [...link, "-o", "scriptA", "-Wl,-T,a.ld"]).ms;
      console.log(`LDRES fns ${nf} lits ${nd} rep ${rep} plain_ms ${plain} script_ms ${scripted}`);
    }
    const got = run("nm", ["-n", "scriptA"]).out.split("\n").map((l) => l.split(" ")[2] ?? "").filter((s) => /^f\d+_\d+$/.test(s));
    console.log("LDRES first-ordered-match", got.slice(0, 3).join(",") === fns.slice(0, 3).join(","), got.slice(0, 3).join(","));
  }
}, 600000);
