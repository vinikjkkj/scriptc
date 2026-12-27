interface Wide { a: string; b: string; extra: string }
interface Narrow { a: string; b: string }
const wide: Wide = { a: "A", b: "B", extra: "X" }
const narrow: Narrow = wide
narrow.a = "A2"
wide.b = "B2"
console.log(wide.a, narrow.b, wide === narrow, "extra" in narrow)
