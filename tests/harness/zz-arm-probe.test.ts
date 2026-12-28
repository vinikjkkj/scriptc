import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const BOX = "function Box(v) { this.v = v }\n";
const FROM = BOX + "Box.from = function (v) { return new Box(v) }\nBox.prototype.get = function () { return this.v }\n" +
  "var b = Box.from(1)\nconsole.log(b.get() + ' ' + String(b instanceof Box) + ' ' + String(new Box(2) instanceof Box))\n";
const EXPANDO = BOX + "Box.zero = new Box(0)\nBox.zero.shown = function () { return 'z' }\n" +
  "Box.prototype.next = function () { return Box.zero.v + Box.zero.shown() }\n" +
  "console.log(new Box(1).next() + ' ' + String(Box.zero instanceof Box))\n";
const PROGRAMS: readonly [string, string][] = [
  ["instanceof-top", FROM],
  ["instanceof-iife", "(function () {\n" + FROM + "})()\n"],
  ["expando-top", EXPANDO],
  ["expando-iife", "(function () {\n" + EXPANDO + "})()\n"],
];

test("what each program answers with the class arm off and on", async () => {
  for (const [name, src] of PROGRAMS) {
    for (const arm of ["off", "on"]) {
      if (arm === "on") process.env["SCRIPTC_PROTOCLASS"] = "1";
      else delete process.env["SCRIPTC_PROTOCLASS"];
      for (const backend of ["c", "llvm"] as const) {
        const dir = await mkdtemp(join(process.env["TMPDIR"] ?? "/tmp", "probe-"));
        const file = join(dir, "main.js");
        await writeFile(file, src, "utf8");
        const node = execFileSync(process.execPath, [file], { encoding: "utf8" });
        const res = await compile(file, { outPath: join(dir, exeName("program")), outDir: dir, backend });
        let out = "", status: number | string | null = "build-failed";
        if (res.ok) {
          try { out = execFileSync(res.binaryPath!, [], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); status = 0; }
          catch (e) { const err = e as { status?: number; stdout?: string; stderr?: string }; out = (err.stdout ?? "") + (err.stderr ?? "").slice(0, 200); status = err.status ?? null; }
        } else out = (res.diagnostics ?? []).map((d) => `${d.code} ${d.message.slice(0, 120)}`).join(" | ");
        console.log(`PROBE ${name} arm=${arm} ${backend} exit=${String(status)} same=${String(status === 0 && out === node)} got=${JSON.stringify(out)} node=${JSON.stringify(node)}`);
      }
    }
  }
}, 900_000);
