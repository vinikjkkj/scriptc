// The last outside reference to a cyclic record is held through a narrower, acyclic type: dropping it must still offer the
// object to the cycle collector. The output cannot show a leak; the reference-count audit of the sanitized lane does.
interface Wide { a: number; next: Wide | null }
interface Narrow { a: number }
function make(i: number): Narrow | null {
    const w: Wide = { a: i, next: null }
    w.next = w
    if (i < 0) return null
    return w
}
let sum = 0
for (let i = 0; i < 2000; i += 1) {
    const n = make(i)
    if (n) sum += n.a
}
console.log('sum', sum)
