import { Conversation, decode, type IConversation } from './proto.js'
function canon(value: unknown, depth: number): unknown {
  if (value === undefined) return '<undefined>'
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((i: unknown) => canon(i, depth + 1))
  const out: Record<string, unknown> = {}
  const source = value as Record<string, unknown>
  for (const key of Object.keys(source)) out[key] = canon(source[key], depth + 1)
  return out
}
function say(label: string, value: unknown): void {
  console.log(label, JSON.stringify(canon(value, 0)))
}
type Item = { kind: 'conversations'; value: Omit<IConversation, 'messages'> } | { kind: 'other'; value: number }
function deliver(item: Item): void {
  say('a item', item)
  if (item.kind === 'conversations') {
    say('b value', item.value)
    console.log('b in', 'messages' in item.value, 'newJid' in item.value, item.value.newJid === null)
  }
}
const c = decode()
say('c class', c)
const u: unknown = decode()
say('d unknown', u)
const i: IConversation = decode()
say('e interface', i)
console.log('e in', 'messages' in i, 'newJid' in i)
const o: Omit<IConversation, 'messages'> = i
say('f omit of interface', o)
deliver({ kind: 'conversations', value: decode() })
deliver({ kind: 'conversations', value: i })
const n = new Conversation({ id: 'y', name: 'z' })
say('g constructed', n)
deliver({ kind: 'conversations', value: n })

type M = { text: string; title?: string; thumb?: Uint8Array; n?: number }
function make(t: string | undefined, b: Uint8Array | undefined, k: number | undefined): M {
  return { text: 'a', title: t, thumb: b, n: k }
}
say('h literal undefined', make(undefined, undefined, undefined))
const w: M = { text: 'a' }
w.title = undefined
say('i written undefined', w)
function narrow(m: M): { text: string; title?: string } {
  return m
}
say('j narrowed', narrow(make(undefined, undefined, 1)))
