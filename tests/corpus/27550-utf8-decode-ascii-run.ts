// Buffer#toString('utf8') over runs of every length around the eight byte step, with one non-ASCII or invalid byte at every position.
const show = (b: Buffer, enc: string, from = 0, to = b.length) => {
    const s = b.toString(enc as BufferEncoding, from, to)
    return s.length + ':' + JSON.stringify(s)
}
for (let n = 0; n <= 20; n++) {
    const plain = Buffer.alloc(n)
    for (let i = 0; i < n; i++) plain[i] = 33 + ((i * 7) % 90)
    console.log(n, show(plain, 'utf8'), show(plain, 'UTF-8'))
    for (let at = 0; at < n; at++) {
        const b = Buffer.from(plain)
        b[at] = 0x80
        const two = Buffer.from(plain)
        two[at] = 0xc3
        if (at + 1 < n) two[at + 1] = 0xa9
        console.log(n, at, show(b, 'utf8'), show(two, 'utf8'))
    }
}
console.log(show(Buffer.from([0]), 'utf8'), show(Buffer.from([0, 0, 65]), 'utf8'))
console.log(show(Buffer.from('5511999999999@s.whatsapp.net'), 'utf8', 2, 15))
