// A protobuf-style instance (defaults on the prototype, only the decoded members of its own) handed to a typed callback.
interface IConv { id?: string | null; newJid?: string | null; name?: string | null; participant?: string[] | null }
type Item = { kind: 'conversations'; value: IConv } | { kind: 'other'; value: number }
const Conv: any = function (this: any) { this.participant = [] }
Conv.prototype.id = ''
Conv.prototype.newJid = null
Conv.prototype.name = null
function decode(): any {
    const m = new Conv()
    m.id = 'x'
    return m
}
function show(label: string, v: IConv): void {
    console.log(label, JSON.stringify(v), 'newJid' in v, Object.keys(v).join(), v.newJid === null, v.newJid === undefined)
}
const sink = { item: (item: Item): void => { if (item.kind === 'conversations') { show('item', item.value); console.log(JSON.stringify(item)) } } }
const record: any = decode()
show('direct', record)
sink.item({ kind: 'conversations', value: record })
const typed: IConv = decode()
show('typed', typed)
