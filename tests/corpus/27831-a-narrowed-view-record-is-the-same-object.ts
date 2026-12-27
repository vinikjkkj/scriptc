// The narrowed record is the object it was narrowed from: writes and deletes are seen through both names, and they compare equal.
type Wide = { id: string; name?: string; count?: number; tags: string[]; messages?: string[] }
type Narrow = { id: string; name?: string; count?: number; tags: string[] }

function decode(): Wide {
  const made: unknown = JSON.parse('{"id":"x","name":"a","tags":["t"],"messages":[]}')
  return made as Wide
}

const wide = decode()
const narrow: Narrow = wide
const other: Narrow = wide
console.log(narrow === other, narrow.name, wide.name)
narrow.name = 'through-narrow'
console.log(wide.name, narrow.name)
wide.name = 'through-wide'
console.log(wide.name, narrow.name)
narrow.count = 2
console.log(wide.count, Object.keys(wide).join())
wide.messages?.push('m')
console.log(JSON.stringify(narrow))
narrow.tags.push('u')
console.log(wide.tags.join())
delete narrow.name
console.log('name' in wide, 'name' in narrow, wide.name, JSON.stringify(wide))
wide.name = 'late'
console.log(narrow.name, Object.keys(narrow).join())
const again: Narrow = wide
console.log(again === narrow, again === other)

// A source built by a literal has no object behind it and is read as before.
type Built = { id: string; name?: string; count?: number; tags: string[]; extra?: string }
const literal: Built = { id: 'l', name: 'b', tags: [], extra: 'z' }
const fromLiteral: Narrow = literal
console.log(fromLiteral.id, fromLiteral.name, fromLiteral.tags.length)
