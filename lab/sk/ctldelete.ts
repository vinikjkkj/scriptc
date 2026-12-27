type Wide = { id: string; name?: string; count?: number }
const made: unknown = JSON.parse('{"id":"x","name":"a"}')
const wide = made as Wide
delete wide.name
console.log('name' in wide, wide.name, JSON.stringify(wide))
wide.name = 'late'
console.log(wide.name, Object.keys(wide).join())
