interface Wide { a: string; b: string; extra: string }
interface Narrow { a: string; b: string }
const wide: Wide = { a: "A", b: "B", extra: "X" }
const narrow: Narrow = wide
const s = { ...narrow }
console.log(JSON.stringify(s))
