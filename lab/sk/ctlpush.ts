type Wide = { id: string; tags: string[]; messages?: string[] }
const made: unknown = JSON.parse('{"id":"x","tags":["t"],"messages":[]}')
const wide = made as Wide
wide.messages?.push('m')
console.log(JSON.stringify(wide))
wide.tags.push('u')
console.log(wide.tags.join(), JSON.stringify(wide))
