// The elements cannot merge with the narrow view (a Map member); a wider record can, and grows it past them.
interface Narrow { id: string; note?: string }
interface Stored { id: string; note?: string; extra: Map<string, number> }
interface Wider { id: string; hidden?: boolean; reason?: () => string }
function use(n: Narrow): string {
  return n.id + ":" + (n.note ?? "-") + ":" + String("hidden" in n)
}
function many(list: Narrow[]): string {
  return list.map(use).join()
}
const stored: Stored[] = [{ id: "a", extra: new Map([["k", 1]]) }, { id: "b", note: "n", extra: new Map() }]
console.log(many(stored), stored[0]!.extra.get("k"))
const wider: Wider = { id: "t", hidden: true, reason: () => "r" }
const alias: Narrow = wider
console.log(use(alias), wider.reason?.(), JSON.stringify(alias))
alias.note = "written"
console.log((alias as Wider).hidden, JSON.stringify(wider))
wider.hidden = false
console.log(alias.note, JSON.stringify(alias))
