// Buffer#write of a utf8 string writes from the string itself, without a temporary buffer: offsets, lengths that cut a character, strings
// longer than the room left, lone surrogates, the other encodings, and the same through an untyped receiver.
const texts: string[] = ['', 'a', 'hello world', 'héllo', 'a€b', 'x😀y', '\ud800', 'z\udc00', 'é'.repeat(20)]

function show(b: Buffer, n: number): string {
    return `${n}:${b.toString('hex')}`
}

for (const text of texts) {
    for (const off of [0, 1, 5]) {
        const b = Buffer.alloc(9, 0x2e)
        console.log(show(b, b.write(text, off)))
        for (const len of [0, 1, 2, 3, 4, 7]) {
            const c = Buffer.alloc(9, 0x2e)
            console.log(off, len, show(c, c.write(text, off, len)))
        }
    }
}

for (const enc of ['utf8', 'latin1', 'ascii', 'utf16le', 'hex', 'base64', 'base64url', 'binary', 'ucs2'] as BufferEncoding[]) {
    const b = Buffer.alloc(12, 0x2e)
    console.log(enc, show(b, b.write('a1ffZm9v€', 2, 7, enc)))
}

const anyBuf: any = Buffer.alloc(10, 0x2e)
console.log(show(anyBuf, anyBuf.write('ab€cd', 1)))
console.log(show(anyBuf, anyBuf.write('€€€€', 0, 'utf8')))
console.log(show(anyBuf, anyBuf.write('6869', 8, 'hex')))

let total = 0
const big = Buffer.alloc(64 * 1024)
let at = 0
for (let i = 0; i < 20000; i += 1) {
    const n = big.write(`p${i}é`, at)
    total += n
    at = (at + n) % (64 * 1024 - 32)
}
console.log(total, big.subarray(0, 40).toString())
