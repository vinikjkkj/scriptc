import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { compile } from "@scriptc/compiler";

const head = `"use strict";
function Writer() { this.len = 0; }
Writer.create = function () { return new Writer(); };
Writer.prototype.reset = function () { this.len = 0; return this; };
Writer.prototype.uint32 = function (v) { this.len += v; return this; };
Writer.prototype.finish = function () { return this.len; };
var Msg = {};
Msg.encode = function (m, w) {
  w || (w = (Writer._shared || (Writer._shared = Writer.create())).reset());
  if (m.id != null) w.uint32(m.id);
  return w;
};
module.exports.Msg = Msg;
`;

// name, text added to the module, the expression a caller uses to get hold of the thing
const cases: [string, string, string][] = [
  ["control-private", "", "undefined"],
  ["control-returned", "module.exports.reach = function () { return Writer; };", "lib.reach()"],
  ["shared", "module.exports.reach = function () { return Writer._shared; };", "lib.reach()"],
  ["create", "module.exports.reach = function () { return Writer.create; };", "lib.reach()"],
  ["proto", "module.exports.proto = Writer.prototype;", "lib.proto.constructor"],
  ["instance", "module.exports.one = new Writer();", "lib.one.constructor"],
  ["factory", "module.exports.mk = function () { return new Writer(); };", "lib.mk().constructor"],
  ["createalias", "module.exports.mk = Writer.create;", "lib.mk().constructor"],
  ["localalias", "module.exports.reach = function () { var a = Writer; return a; };", "lib.reach()"],
  ["destructure", "module.exports.reach = function () { var { create } = Writer; return create; };", "lib.reach()"],
  ["binddefault", "module.exports.reach = function () { var { x = Writer } = {}; return x; };", "lib.reach()"],
  ["latewrite", "var g; function set() { g = Writer; } module.exports.reach = function () { set(); return g; };", "lib.reach()"],
  ["assignvalue", "var g; module.exports.reach = function () { return (g = Writer); };", "lib.reach()"],
  ["ctorkey", "var o = {}; o.constructor = Writer; module.exports.o = o;", "lib.o.constructor"],
  ["exportskey", "module.exports.reach = function () { var o = {}; o.exports = Writer; return o.exports; };", "lib.reach()"],
  ["callofnamer", "function a() { return Writer; } module.exports.reach = function () { return a(); };", "lib.reach()"],
  ["thisstatic", "Writer.self = function () { return this; }; module.exports.reach = function () { return Writer.self(); };", "lib.reach()"],
  ["subclass", "function BW() { Writer.call(this); } BW.prototype = Object.create(Writer.prototype); BW.prototype.constructor = BW; module.exports.BW = BW;", "Object.getPrototypeOf(lib.BW.prototype).constructor"],
  ["toplevel", "globalThis.LEAK = Writer;", "globalThis.LEAK"],
  ["topclass", "module.exports.S = class extends Writer {};", "Object.getPrototypeOf(lib.S)"],
  ["defineget", "Object.defineProperty(module.exports, 'w', { enumerable: true, get: function () { return Writer; } });", "lib.w"],
  ["litgetter", "module.exports.o = { get w() { return Writer; } };", "lib.o.w"],
  ["evalname", "module.exports.reach = function () { return eval('Writer'); };", "lib.reach()"],
];

test("calltree attack", async () => {
  const root = mkdtempSync(join(tmpdir(), "calltree-"));
  process.env["SCRIPTC_CALLTREE"] = "report";
  const out: string[] = [];
  for (const [name, extra, expr] of cases) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "lib.js"), head + extra + "\n");
    writeFileSync(
      join(dir, "main.js"),
      `const lib = require("./lib.js");\nconsole.log(lib.Msg.encode({ id: 1 }).finish());\nconst x = ${expr};\nconsole.log(x === undefined ? "none" : x.name === "Writer" ? "GOT-constructor" : x === Object(x) && x.constructor && x.constructor.name === "Writer" ? "GOT-shared-writer" : typeof x === "function" ? "GOT-function " + String(x).replace(/\\s+/g, " ") : typeof x);\n`,
    );
    let node = "";
    try {
      node = execFileSync(process.execPath, [join(dir, "main.js")], { encoding: "utf8" }).trim().split("\n").join(" | ");
    } catch (e) {
      node = "node failed: " + String(e).slice(0, 200);
    }
    const lines: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
      const s = String(chunk);
      if (s.startsWith("CALLTREE")) {
        lines.push(s.trim());
        return true;
      }
      return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write;
    let failed = "";
    try {
      const r = await compile(join(dir, "main.js"), { outPath: join(dir, "bin"), outDir: dir, backend: "c" });
      if (!r.ok) failed = r.diagnostics.map((d) => d.code).join(",");
    } catch (e) {
      failed = "threw " + String(e).slice(0, 200);
    } finally {
      process.stderr.write = write;
    }
    const verdict = lines.filter((l) => /writer constructor|REFUSED|files /.test(l)).map((l) => l.replace(/^CALLTREE\s+/, "").replace(/ in \S+:\d+/, ""));
    out.push(`ATTACK ${name} || node: ${node} || ${verdict.join(" ; ") || "no report"}${failed ? " || compile: " + failed : ""}`);
  }
  console.log(out.join("\n"));
}, 3_000_000);
