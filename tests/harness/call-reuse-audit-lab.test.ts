import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const probes: [string, string, string][] = [
 [
  "add",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 3; } });\nfunction conv(a) {\n  const x = H + 1;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "add-str",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ toString() { n++; return 'h'; } });\nfunction conv(a) {\n  const x = H + '';\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "lt",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 3; } });\nfunction conv(a) {\n  const x = H < 2;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "gt",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 3; } });\nfunction conv(a) {\n  const x = H > 2;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "le",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 3; } });\nfunction conv(a) {\n  const x = H <= 2;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "ge",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 3; } });\nfunction conv(a) {\n  const x = H >= 2;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "looseEq",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 3; } });\nfunction conv(a) {\n  const x = H == 3;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "toNumber",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 3; } });\nfunction conv(a) {\n  const x = Number(H);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "unary-plus",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 3; } });\nfunction conv(a) {\n  const x = +H;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "arith",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 3; } });\nfunction conv(a) {\n  const x = H * 2;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "toString",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ toString() { n++; return 'h'; } });\nfunction conv(a) {\n  const x = String(H);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "template",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ toString() { n++; return 'h'; } });\nfunction conv(a) {\n  const x = `${H}`;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "invoke-toString",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ toString() { n++; return 'h'; } });\nfunction conv(a) {\n  const x = H.toString();\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "invoke-has",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ has(k) { n++; return true; } });\nfunction conv(a) {\n  const x = H.has('k');\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "concat",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ toString() { n++; return 'h'; } });\nfunction conv(a) {\n  const x = 'a'.concat(H);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "math",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 3; } });\nfunction conv(a) {\n  const x = Math.floor(H) + Math.max(H, 1);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "parseInt",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ toString() { n++; return 'h'; } });\nfunction conv(a) {\n  const x = parseInt(H, 36);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "big-asUintN",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 5n; } });\nfunction conv(a) {\n  const x = BigInt.asUintN(8, H);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "byteLength",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 'ab'; } });\nfunction conv(a) {\n  const x = Buffer.byteLength(H);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "isEncoding",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ toString() { n++; return 'h'; } });\nfunction conv(a) {\n  const x = Buffer.isEncoding(H);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "buffer-from",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 'ab'; } });\nfunction conv(a) {\n  const x = Buffer.from(H).length;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "get-class",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nclass C { get p() { n++; return 7; } }\nconst H = id(new C());\nfunction conv(a) {\n  const x = H.p;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "get-defined",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({});\nObject.defineProperty(H, 'p', { get() { n++; return 7; }, enumerable: true });\nfunction conv(a) {\n  const x = H.p;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "get-proxy",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id(new Proxy({ p: 7 }, { get(t, k) { n++; return t[k]; }, has(t, k) { n++; return k in t; }, getOwnPropertyDescriptor(t, k) { n++; return Reflect.getOwnPropertyDescriptor(t, k); } }));\nfunction conv(a) {\n  const x = H.p;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "get-key",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nclass C { get p() { n++; return 7; } }\nconst H = id(new C());\nfunction conv(a) {\n  const k = a.length > 0 ? 'p' : 'q';\n  const x = H[k];\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "in-proxy",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id(new Proxy({ p: 7 }, { get(t, k) { n++; return t[k]; }, has(t, k) { n++; return k in t; }, getOwnPropertyDescriptor(t, k) { n++; return Reflect.getOwnPropertyDescriptor(t, k); } }));\nfunction conv(a) {\n  const x = 'p' in H;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "hasOwn-proxy",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id(new Proxy({ p: 7 }, { get(t, k) { n++; return t[k]; }, has(t, k) { n++; return k in t; }, getOwnPropertyDescriptor(t, k) { n++; return Reflect.getOwnPropertyDescriptor(t, k); } }));\nfunction conv(a) {\n  const x = Object.hasOwn(H, 'p');\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "destructure",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({});\nObject.defineProperty(H, 'p', { get() { n++; return 7; }, enumerable: true });\nfunction conv(a) {\n  const { p: x } = H;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "spread",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({});\nObject.defineProperty(H, 'p', { get() { n++; return 7; }, enumerable: true });\nfunction conv(a) {\n  const o = { ...H };\n  const x = o.p;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "optional",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nclass C { get p() { n++; return 7; } }\nconst H = id(new C());\nfunction conv(a) {\n  const x = H?.p ?? 0;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "symbol-get",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst s = Symbol('s');\nconst H = id({});\nObject.defineProperty(H, s, { get() { n++; return 7; } });\nfunction conv(a) {\n  const x = H[s];\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "symbol-hasOwn",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst s = Symbol('s');\nconst H = id(new Proxy({}, { getOwnPropertyDescriptor(t, k) { n++; return undefined; } }));\nfunction conv(a) {\n  const x = Object.hasOwn(H, s);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "tag",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ get [Symbol.toStringTag]() { n++; return 'T'; } });\nfunction conv(a) {\n  const x = Object.prototype.toString.call(H);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "hasInstance",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst K = id({ [Symbol.hasInstance](v) { n++; return true; } });\nfunction conv(a) {\n  const x = a instanceof K;\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "caught",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id(new (class E { get p() { n++; return 7; } })());\nfunction conv(a) {\n  let x = 0;\n  try { throw H; } catch (e) { x = e.p; }\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "isBuffer",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id(new Proxy({ p: 7 }, { get(t, k) { n++; return t[k]; }, has(t, k) { n++; return k in t; }, getOwnPropertyDescriptor(t, k) { n++; return Reflect.getOwnPropertyDescriptor(t, k); } }));\nfunction conv(a) {\n  const x = Buffer.isBuffer(H);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "array-includes",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ valueOf() { n++; return 3; } });\nfunction conv(a) {\n  const x = [1, 2].includes(H);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "call-value",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id(function () { n++; return 7; });\nfunction conv(a) {\n  const x = H();\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "call-native-hook",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\nconst H = id({ toString() { n++; return 'h'; } });\nfunction conv(a) {\n  const f = String;\n  const x = f(H);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "lean-twin",
  "'use strict';\nlet n = 0;\nfunction id(v) { return v; }\n\nfunction conv(a) {\n  const h = (o) => { const k = o.k; n++; return k; };\n  const g = id(h), o = { k: 1 };\n  const x = g(o);\n  return { v: String(x) + a };\n}\nfunction run() {\n  const r = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv('s');\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "cjs"
 ],
 [
  "lean-twin-rest",
  "let n = 0;\ntype Rest = (...args: unknown[]) => unknown;\nconst h = (o: { k: number }): number => {\n  const k = o.k;\n  n++;\n  return k;\n};\nconst d: unknown = h;\nconst viaRest = d as Rest;\n\nfunction conv(a: string): unknown {\n  const x = viaRest({ k: 1 });\n  return { v: String(x) + a };\n}\nfunction run(): void {\n  const r: any[] = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv(\"s\");\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "ts"
 ],
 [
  "lean-twin-rest-dyn",
  "let n = 0;\ntype Rest = (...args: unknown[]) => unknown;\nconst h = (o: { k: number }): number => {\n  const k = o.k;\n  n++;\n  return k;\n};\nconst d: unknown = h;\nconst viaRest = d as Rest;\nconst back: any = viaRest;\nfunction conv(a: string): unknown {\n  const x = back({ k: 1 });\n  return { v: String(x) + a };\n}\nfunction run(): void {\n  const r: any[] = new Array(3);\n  for (let i = 0; i < 3; i++) r[i] = conv(\"s\");\n  console.log(r[0].v, r[1].v, r[2].v, n);\n}\nrun();\n",
  "ts"
 ]
];

async function probe(name: string, source: string, ext: string, backend: "c" | "llvm", audit: "1" | "plant"): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-audit-"));
  const entry = join(dir, `p.${ext}`);
  writeFileSync(entry, source);
  const binary = join(dir, exeName("m"));
  process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
  process.env["SCRIPTC_CALLREUSE"] = "1";
  process.env["SCRIPTC_CALLREUSE_AUDIT"] = audit;
  const writes: string[] = [];
  const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => (writes.push(String(chunk)), true));
  const rep = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void writes.push(a.join(" ") + "\n"));
  let why = "";
  try {
    const r = await compile(entry, { outPath: binary, outDir: dir, backend });
    if (!r.ok) why = r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ");
  } catch (e) {
    why = String(e);
  } finally {
    spy.mockRestore();
    rep.mockRestore();
    delete process.env["SCRIPTC_CALLREUSE"];
    delete process.env["SCRIPTC_CALLREUSE_AUDIT"];
    delete process.env["SCRIPTC_CACHE_DIR"];
  }
  const node = spawnSync(process.execPath, ext === "ts" ? ["--experimental-strip-types", entry] : [entry], { encoding: "utf8" });
  const entered = node.stdout.trim().split(" ").pop();
  if (why !== "") {
    console.log(`PROBE ${name} ${backend} node-n=${entered} NOCOMPILE ${why.slice(0, 160)}`);
    return;
  }
  const report = writes.join("").split("\n").filter((l) => /^CALLREUSE (qualifies|miss) .*-> \S*conv/.test(l)).map((l) => l.replace(/^.*-> \S*conv\S*/, "").slice(0, 90));
  const own = spawnSync(binary, [], { env: { ...process.env, SCRIPTC_CALLREUSE_STATS: "1" }, encoding: "utf8" });
  const stats = /find=(\d+) hit=(\d+) .*audit=(\d+)/.exec(own.stderr);
  const abort = /callreuse audit: (.*)/.exec(own.stderr)?.[1] ?? "-";
  const same = own.stdout === node.stdout && own.status === node.status;
  const summary = writes.join("").split("\n").find((l) => l.startsWith("CALLREUSE summary"))?.slice(18) ?? "-";
  console.log(`PROBE ${name} ${backend} audit-mode=${audit} [${summary}] last=${/ last=(.*)/.exec(own.stderr)?.[1] ?? "-"} node-n=${entered} same=${same} find=${stats?.[1] ?? "-"} hit=${stats?.[2] ?? "-"} audit=${stats?.[3] ?? "-"} abort=${abort} site=${report.join("|")}${same ? "" : ` got=${JSON.stringify(own.stdout.slice(0, 120))} node=${JSON.stringify(node.stdout.slice(0, 120))}`}`);
  if (audit === "1") expect(abort).toBe("-");
}

test.each(probes)("probe %s on C", async (name, source, ext) => {
  await probe(name, source, ext, "c", "1");
});
test.each(probes)("probe %s on LLVM", async (name, source, ext) => {
  await probe(name, source, ext, "llvm", "1");
});
// what the plant does where a twin is reached through a rest adapter (recorded, not asserted)
test.each(probes.filter((p) => p[0].startsWith("lean-twin")))("plant %s", async (name, source, ext) => {
  await probe(name, source, ext, "c", "plant");
  await probe(name, source, ext, "llvm", "plant");
});
