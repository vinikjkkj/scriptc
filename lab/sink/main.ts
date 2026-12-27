import { Conversation, type IConv } from './proto.cjs'
type Item = { kind: 'conversations'; value: IConv } | { kind: 'other'; value: number }
function show(label: string, v: IConv): void {
    console.log(label, JSON.stringify(v), 'newJid' in v, Object.keys(v).join(), v.newJid === null, v.newJid === undefined)
}
const sink = { item: (item: Item): void => { if (item.kind === 'conversations') { show('item', item.value); console.log(JSON.stringify(item)) } } }
const conversation = Conversation.decode()
show('direct', conversation)
sink.item({ kind: 'conversations', value: conversation })
