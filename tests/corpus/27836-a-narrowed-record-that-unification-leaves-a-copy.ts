// Unification refuses this pair as it refuses a session record and its snapshot: the narrow record is also built on its own, and the
// member the narrowing drops cannot be given to it. So the narrowing is a copy in the shipped build, and only the view grant keeps
// the object.
type Session = { id: string; raw: Uint8Array; prev: string[] }
type Snapshot = { id: string; raw: Uint8Array }

function decode(): Session {
  const source = JSON.parse('{"id":"x"}') as Record<string, unknown>
  source.raw = new Uint8Array([1, 2])
  source.prev = ['old']
  const made: unknown = source
  return made as Session
}

function keys(v: Snapshot): string { return Object.keys(v).join() }

const fresh: Snapshot = { id: 'y', raw: new Uint8Array([3]) }
console.log(keys(fresh))
console.log(keys(decode()))
