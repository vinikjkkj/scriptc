interface Wide { a: string; b: string; extra: string }
interface Narrow { a: string; b: string }
const wide: Wide = { extra: "X", b: "B", a: "A" }
const narrow: Narrow = wide
console.log(Object.keys(narrow).join("|"))
