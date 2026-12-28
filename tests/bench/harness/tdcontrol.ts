// blind control of the tree counter: four record types, one consumer each
interface R1 { id: string; tags: string[]; a: number }
interface R2 { id: string; tags: string[]; b: number }
interface R3 { id: string; tags: string[]; c: number }
interface R4 { id: string; tags: string[]; d: number }
function enumerate(x: unknown): number { return JSON.stringify(x).length }
function byKey(x: unknown): number { const o = x as { id?: unknown }; return typeof o.id === "string" ? 1 : 0 }
function ignore(x: unknown): number { return 1 }
function back(x: unknown): number { const r = x as R4; return r.d + r.tags.length }
let s = 0
for (let i = 0; i < 100; i++) {
  const r1: R1 = { id: "a" + i, tags: ["t" + i], a: i }
  const r2: R2 = { id: "b" + i, tags: ["t" + i], b: i }
  const r3: R3 = { id: "c" + i, tags: ["t" + i], c: i }
  const r4: R4 = { id: "d" + i, tags: ["t" + i], d: i }
  s += enumerate(r1) + byKey(r2) + ignore(r3) + back(r4)
}
console.log(s)
