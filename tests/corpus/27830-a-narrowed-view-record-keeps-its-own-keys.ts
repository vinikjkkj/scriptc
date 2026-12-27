// A record read off a dynamic object, then narrowed to a type that drops a member: the object's own keys stay its own keys,
// inherited members stay inherited, and the member the narrow type does not name is still there.
type Wide = { id: string; name?: string | null; newJid?: string | null; pinned?: number | null; tc?: Uint8Array; messages?: string[] }
type Item = { kind: 'conversations'; value: Omit<Wide, 'messages'> } | { kind: 'other'; value: number }

const defaults = { newJid: null, pinned: null }
function decode(): Wide {
  const source = Object.create(defaults) as Record<string, unknown>
  source.id = 'x'
  source.messages = []
  source.name = 'n'
  source.tc = new Uint8Array([1, 2])
  const made: unknown = source
  return made as Wide
}

function show(label: string, value: Omit<Wide, 'messages'>): void {
  console.log(label, Object.keys(value).join(), 'messages' in value, 'newJid' in value, 'pinned' in value, value.newJid === null, value.name, value.tc?.length)
  console.log(label, JSON.stringify(value), Object.keys({ ...value }).join())
  const seen: string[] = []
  for (const k in value) seen.push(k)
  console.log(label, seen.join())
}

function deliver(item: Item): void {
  if (item.kind === 'conversations') show('item', item.value)
}

const wide = decode()
const narrow: Omit<Wide, 'messages'> = wide
show('assigned', narrow)
show('passed', wide)
deliver({ kind: 'conversations', value: wide })
deliver({ kind: 'conversations', value: decode() })
const other: Pick<Wide, 'id' | 'name'> = wide
console.log(Object.keys(other).join(), JSON.stringify(other))
