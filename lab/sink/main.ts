import { decode, type IConversation } from './proto.js'
type Item = { kind: 'conversations'; value: IConversation } | { kind: 'other'; value: number }
interface Sink { item(item: Item): void | Promise<void> }
function show(label: string, v: IConversation): void {
  console.log(label, JSON.stringify(v), 'newJid' in v, Object.keys(v).join(), v.newJid === null, v.newJid === undefined)
}
function deliver(sink: Sink, item: Item): void {
  void sink.item(item)
}
const sink: Sink = {
  item: (item: Item): void => {
    if (item.kind !== 'conversations') return
    show('item', item.value)
    console.log(JSON.stringify(item))
    const v: unknown = item.value
    console.log(JSON.stringify(v), Object.keys(v as Record<string, unknown>).join())
    const copy = { ...item.value }
    console.log(JSON.stringify(copy), Object.keys(copy).join())
  }
}
const conversation = decode()
show('direct', conversation)
deliver(sink, { kind: 'conversations', value: conversation })
deliver(sink, { kind: 'conversations', value: decode() })
const list: IConversation[] = [decode()]
for (const c of list) show('list', c)
