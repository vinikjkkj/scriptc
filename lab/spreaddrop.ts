// 1: a literal that spreads a wider record into a narrower declared return type
interface Commons { readonly jid: string; readonly subject: string; readonly ownerPn?: string; readonly ownerName?: string }
interface Meta { readonly jid: string; readonly subject: string; readonly owner?: string }
function commonsOf(pn: string | undefined): Commons {
  return { jid: "g@x", subject: "s", ownerPn: pn, ownerName: "who" }
}
function metaOf(pn: string | undefined): Meta {
  const commons = commonsOf(pn)
  return { ...commons, owner: "o" }
}
console.log("spread", JSON.stringify(metaOf("55")))
console.log("spread-keys", Object.keys(metaOf("55")).join(","))
const many: Meta[] = new Array<Meta>(1)
many[0] = metaOf("56")
console.log("spread-array", JSON.stringify(many))

// 2: view-once wrapping through a computed key over a union of media shapes
interface Image { caption?: string; width?: number; viewOnce?: boolean }
interface Audio { seconds?: number; ptt?: boolean; viewOnce?: boolean }
interface Msg { imageMessage?: Image | null; audioMessage?: Audio | null; conversation?: string | null }
const FIELDS = ["imageMessage", "audioMessage"] as const
function wrap(message: Msg): Msg {
  for (const field of FIELDS) {
    const media = message[field]
    if (media) return { ...message, [field]: { ...media, viewOnce: true } }
  }
  return message
}
console.log("viewonce-image", JSON.stringify(wrap({ imageMessage: { caption: "c", width: 3 } })))
console.log("viewonce-audio", JSON.stringify(wrap({ audioMessage: { seconds: 9, ptt: true } })))

// 3: a store hands back its wider row as the narrower public record
interface Snapshot { readonly id: string; readonly n: number }
interface Row extends Snapshot { readonly expiresAtMs: number }
const rows = new Map<string, Row>()
rows.set("a", { id: "a", n: 1, expiresAtMs: 99 })
function get(id: string): Snapshot | null {
  const row = rows.get(id)
  if (!row) return null
  return row
}
console.log("store", JSON.stringify(get("a")))

// 4: a value delivered to a user callback under a narrower type
interface Conv { readonly id: string }
function deliver(sink: (item: { kind: string; value: Conv }) => void, value: Conv): void {
  sink({ kind: "conversations", value })
}
const conversation = { id: "c", messages: [1, 2] }
deliver((item) => console.log("sink", JSON.stringify(item), "messages" in item.value), conversation)
