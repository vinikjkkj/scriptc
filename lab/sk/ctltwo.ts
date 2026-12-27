type Wide = { id: string; tags: string[]; messages?: string[] }
type Narrow = { id: string; tags: string[] }
const made: unknown = JSON.parse('{"id":"x","tags":["t"],"messages":[]}')
const wide = made as Wide
const narrow = made as Narrow
wide.messages?.push('m')
console.log(JSON.stringify(narrow))
narrow.tags.push('u')
console.log(wide.tags.join(), narrow.tags.join(), JSON.stringify(wide))
