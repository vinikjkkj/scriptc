// The REST shape: a parsed record with a spread of wider commons, returned under the narrower interface,
// stored in an array and handed to a sender that takes unknown.
interface Commons { readonly jid: string; readonly subject: string; readonly ownerPn?: string; readonly ownerName?: string }
interface Meta { readonly jid: string; readonly subject: string; readonly owner?: string }
function commonsOf(raw: string): Commons {
  const attrs: Record<string, string | undefined> = JSON.parse(raw)
  return { jid: attrs.id ?? "", subject: attrs.subject ?? "", ownerPn: attrs.pn, ownerName: attrs.name }
}
function metaOf(raw: string): Meta {
  const commons = commonsOf(raw)
  return { ...commons, owner: "o" }
}
function send(payload: unknown): void {
  console.log("send", JSON.stringify(payload))
}
async function query(raw: string): Promise<Meta> {
  return metaOf(raw)
}
async function queryAll(raws: readonly string[]): Promise<readonly Meta[]> {
  const out = new Array<Meta>(raws.length)
  for (let i = 0; i < raws.length; i += 1) out[i] = metaOf(raws[i] ?? "{}")
  return out
}
async function route(path: string): Promise<unknown> {
  if (path === "one") return await query('{"id":"g","subject":"s","pn":"55","name":"n"}')
  return await queryAll(['{"id":"h","subject":"t","pn":"56"}'])
}
route("one").then(send)
route("all").then(send)
