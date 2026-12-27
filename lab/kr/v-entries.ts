interface Wide { a: string; b: string; extra: string }
interface Narrow { a: string; b: string }
const wide: Wide = { a: "A", b: "B", extra: "X" }
const narrow: Narrow = wide
console.log(Object.entries(narrow).map(([k, v]) => k + "=" + String(v)).join("|"))
