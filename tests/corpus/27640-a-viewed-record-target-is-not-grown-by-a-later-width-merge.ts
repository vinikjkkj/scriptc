// A narrow record viewed over array elements is also handed a wider record with members the elements lack: the view's
// target must keep its fields.
interface Narrow { id: string; note?: string }
interface Stored { id: string; note?: string; extra: number }
interface Wider { id: string; note: string; hidden?: boolean; reason?: () => string }

function use(n: Narrow): string {
  return n.id + ":" + (n.note ?? "-")
}
function many(list: Narrow[]): string {
  return list.map(use).join()
}

const stored: Stored[] = [{ id: "a", extra: 1 }, { id: "b", note: "n", extra: 2 }]
console.log(many(stored), stored[0]!.extra)
const wider: Wider = { id: "t", note: "x", hidden: true, reason: () => "r" }
console.log(use(wider), wider.reason?.(), wider.hidden)
