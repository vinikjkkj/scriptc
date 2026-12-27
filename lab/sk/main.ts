import { decode } from './proto.js'
type Conversation = ReturnType<typeof decode>
type Item = { kind: 'conversations'; value: Omit<Conversation, 'messages'> } | { kind: 'other'; value: number }
function show(label: string, v: unknown): void {
  const o = v as Record<string, unknown>
  console.log(label, JSON.stringify(v), Object.keys(o).join(), 'newJid' in o, 'messages' in o)
}
function deliver(item: Item): void {
  show('item', item)
  if (item.kind === 'conversations') show('value', item.value)
}
const conversation = decode()
show('direct', conversation)
deliver({ kind: 'conversations', value: conversation })
