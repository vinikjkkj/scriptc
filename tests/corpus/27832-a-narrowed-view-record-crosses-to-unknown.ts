// Narrowed, then handed to an 'unknown' parameter: every key of the object is listed.
type Wide = { id: string; name?: string | null; messages?: string[] }

const made: unknown = JSON.parse('{"id":"x","messages":[],"name":null}')
const wide = made as Wide
function say(value: unknown): void {
  const record = value as Record<string, unknown>
  console.log(Object.keys(record).join(), JSON.stringify(value), 'messages' in record)
}
const omitted: Omit<Wide, 'messages'> = wide
say(omitted)
say(wide)
