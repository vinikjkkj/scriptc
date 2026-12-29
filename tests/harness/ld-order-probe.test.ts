/* LAB ONLY: can GNU ld 2.42 order functions and literals without a section-ordering file? */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

const SRC = `#include <stdio.h>
__attribute__((noinline)) int fa(int x){ puts("lit_a_string"); return x+1; }
__attribute__((noinline)) int fb(int x){ puts("lit_b_string"); return x+2; }
__attribute__((noinline)) int fc(int x){ puts("lit_c_string"); return x+3; }
const char da[] __attribute__((used)) = "data_a"; const char db[] __attribute__((used)) = "data_b"; const char dc[] __attribute__((used)) = "data_c";
int main(int c, char **v){ return fa(fb(fc(c))) > 100 || v[0] == da || v[0] == db || v[0] == dc; }
`;

test("ld order probe", () => {
  const dir = mkdtempSync(join(tmpdir(), "ldorder-"));
  const run = (cmd: string, args: string[]) => {
    const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", maxBuffer: 1 << 24 });
    if (r.status !== 0) console.log("LDFAIL", cmd, args.join(" "), r.stderr.slice(0, 800));
    return r.stdout;
  };
  writeFileSync(join(dir, "a.c"), SRC);
  run("clang", ["-O2", "-ffunction-sections", "-fdata-sections", "-c", "a.c", "-o", "a.o"]);
  const link = ["a.o", "-Wl,--gc-sections", "-Wl,--build-id"];
  const show = (tag: string, bin: string) => {
    const nm = run("nm", ["-n", bin]).split("\n").filter((l) => / (f[abc]|main|d[abc])$/.test(l)).map((l) => l.split(" ")[2]).join(",");
    const ph = run("readelf", ["-lW", bin]).split("\n").filter((l) => /^\s+(LOAD|GNU_RELRO|GNU_STACK|NOTE|INTERP|DYNAMIC)/.test(l)).map((l) => { const f = l.trim().split(/\s+/); return `${f[0]}:${f.slice(6, -1).join("")}`; }).join(" ");
    console.log("LDRES", tag, "order", nm, "|", ph);
  };
  run("clang", [...link, "-o", "plain"]);
  show("plain", "plain");
  const verbose = run("clang", [...link, "-o", "v", "-Wl,--verbose"]);
  const script = verbose.split(/^={20,}$/m)[1] ?? "";
  console.log("LDSCRIPT lines", script.split("\n").length, "sorted-rule", script.includes(".text.sorted"));
  console.log(script.split("\n").filter((l) => /\.text|\.rodata|\.data\.rel\.ro|SEGMENT_START/.test(l)).map((l) => "LDLINE " + l).join("\n"));
  writeFileSync(join(dir, "same.ld"), script);
  run("clang", [...link, "-o", "same", "-Wl,-T,same.ld"]);
  show("same-script", "same");
  console.log("LDRES same-script bytes-equal", spawnSync("cmp", ["plain", "same"], { cwd: dir }).status === 0);
  // A: the ordered names first inside .text and .rodata
  const names = ["fc", "fa", "fb"];
  let a = script.replace(/^(\s*\.text\s*:[^\n]*\n\s*\{\n)/m, `$1${names.map((n) => `    *(.text.${n} .text.unlikely.${n} .text.hot.${n})\n`).join("")}`);
  a = a.replace(/^(\s*\.rodata\s*:[^\n]*?\{)/m, `$1 ${["dc", "da", "db"].map((n) => `*(.rodata.${n})`).join(" ")} `);
  console.log("LDRES A edited", a !== script);
  writeFileSync(join(dir, "a.ld"), a);
  run("clang", [...link, "-o", "scriptA", "-Wl,-T,a.ld"]);
  show("A", "scriptA");
  // B: sorted section names on a copy of the object
  run("objcopy", [...names.flatMap((n, i) => ["--rename-section", `.text.${n}=.text.sorted.${String(i).padStart(6, "0")}.${n}`]), "a.o", "b.o"]);
  run("clang", ["b.o", ...link.slice(1), "-o", "secB"]);
  show("B", "secB");
}, 300000);
