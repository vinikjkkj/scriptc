// A wide record handed on as a narrower interface: every own-key surface still answers for the whole object, and writes
// through either name are seen through the other.
interface Wide { a: string; b: string; extra: string }
interface Narrow { a: string; b: string }
const wide: Wide = { a: "A", b: "B", extra: "X" }
const narrow: Narrow = wide
console.log(Object.keys(narrow).join("|"))
console.log(Object.values(narrow).join("|"))
console.log(Object.entries(narrow).map(([k, v]) => k + "=" + String(v)).join("|"))
for (const k in narrow) console.log(k)
const spread = { ...narrow }
console.log(JSON.stringify(spread))
console.log(JSON.stringify(narrow))
narrow.a = "A2"
wide.b = "B2"
console.log(wide.a, narrow.b, "extra" in narrow, JSON.stringify(narrow), JSON.stringify(wide))
// the same where the extra member is optional, set on one value and not on the other
interface Loose { a: string; extra?: string }
interface Tight { a: string }
const full: Loose = { a: "F", extra: "Y" }
const bare: Loose = { a: "G" }
for (const w of [full, bare]) {
  const t: Tight = w
  console.log(Object.keys(t).join("|"), JSON.stringify(t), "extra" in t)
}
