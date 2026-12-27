interface Narrow { id: string; note?: string }
interface Stored { id: string; note?: string; extra: Map<string, number> }
interface Wider { id: string; hidden?: boolean; reason?: () => string }
function use(n: Narrow): string {
  return n.id + ":" + (n.note ?? "-")
}
function many(list: Narrow[]): string {
  return list.map(use).join()
}
const wider: Wider = { id: "t", hidden: true, reason: () => "r" }
const alias: Narrow = wider
console.log(use(alias), wider.reason?.(), wider.hidden)
alias.note = "written"
console.log((alias as Wider).hidden, wider === alias)
wider.hidden = false
console.log(alias.note, (alias as Wider).hidden, (alias as Wider).reason?.())
const stored: Stored[] = [{ id: "a", extra: new Map([["k", 1]]) }, { id: "b", note: "n", extra: new Map() }]
console.log(many(stored), stored[0]!.extra.get("k"))
