// The rest of a narrowed record: everything the object has but what the pattern names.
type Wide = { id: string; a: number; b: number; extra: string }
type Narrow = Pick<Wide, 'id' | 'a'>

function decode(): Wide {
  const made: unknown = JSON.parse('{"id":"x","a":1,"b":2,"extra":"e"}')
  return made as Wide
}

function look(v: Narrow): string {
  const { id, ...rest } = v
  return `${id} ${Object.keys(rest).join()}`
}

console.log(look(decode()))
