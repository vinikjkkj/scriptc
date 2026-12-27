// A spread of a record seen through a narrower type, into a narrower record again.
interface Inner { id: number; name: string }
interface Outer extends Inner { note: string }
const full: Outer = { id: 1, name: 'n', note: 'x' }
function view(): Inner { return full }
const seen = view()
console.log(JSON.stringify(seen))
const again: { id: number } = { ...seen }
console.log(again.id, JSON.stringify(again))
