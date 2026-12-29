// Arrays past the reservation threshold are built and dropped over and over, so that a later one can take the memory an earlier one had. A new
// array must read as fresh: zeros where it was filled with zeros, holes where it has holes, and its own values everywhere else.
function pushed(n: number, k: number): number {
    const a: number[] = []
    for (let i = 0; i < n; i += 1) a.push(i * 7 + k)
    let sum = 0
    for (const v of a) sum += v
    return sum
}

function zeros(n: number): string {
    const a: number[] = new Array(n).fill(0)
    let nonzero = 0
    for (const v of a) if (v !== 0) nonzero += 1
    a[n - 1] = 5
    return `${a.length}/${nonzero}/${a[n - 1]}`
}

function holes(n: number): string {
    const a: (string | undefined)[] = new Array(n)
    let present = 0
    for (let i = 0; i < n; i += 1) if (a[i] !== undefined) present += 1
    for (let i = 0; i < n; i += 3) a[i] = `s${i}`
    return `${a.length}/${present}/${a[0]}/${a[1]}`
}

function words(n: number): string {
    const a: string[] = []
    for (let i = 0; i < n; i += 1) a.push('w' + i)
    return `${a.length}:${a[0]}:${a[n - 1]}`
}

for (let round = 0; round < 40; round += 1) {
    const n = 1100 + (round % 5) * 700
    console.log(round, pushed(n, round), zeros(n), holes(n), words(n), zeros(1025), pushed(9000, round), zeros(2048))
}

// several alive at once, then dropped together, then a larger and a smaller one
function many(k: number): number {
    const all: number[][] = []
    for (let j = 0; j < 7; j += 1) {
        const a: number[] = []
        for (let i = 0; i < 1500 + j * 10; i += 1) a.push(j * 100000 + i + k)
        all.push(a)
    }
    return all.reduce((s, a) => s + a[0]! + a[a.length - 1]!, 0)
}
console.log(many(1), many(2), zeros(3000), zeros(20000), zeros(1100), holes(5000))

const flat = [1, 2, 3, 4, 5].flatMap((x) => new Array<number>(600).fill(x))
console.log(flat.length, flat[0], flat[flat.length - 1], zeros(flat.length))
