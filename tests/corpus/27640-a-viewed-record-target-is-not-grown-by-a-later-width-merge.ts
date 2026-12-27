// The elements cannot merge with the narrow view (a Map member); a wider record can, and grows it past them.
interface Narrow { id: string; note?: string }
interface Stored { id: string; note?: string; extra: Map<string, number> }
interface Wider { id: string; hidden?: boolean }
function use(n: Narrow): string {
  return n.id + ":" + (n.note ?? "-")
}
function many(list: Narrow[]): string {
  return list.map(use).join()
}
const stored: Stored[] = [{ id: "a", extra: new Map([["k", 1]]) }, { id: "b", note: "n", extra: new Map() }]
console.log(many(stored), stored[0]!.extra.get("k"))
const wider: Wider = { id: "t", hidden: true }
const alias: Narrow = wider
console.log(use(alias), wider.hidden)
alias.note = "written"
console.log((alias as Wider).hidden)
wider.hidden = false
console.log(alias.note, (alias as Wider).hidden)
