// LAB control: the direct answer must go off when Buffer gets a symbol property.
const b: any = Buffer.from('abcdef')
const vals: any[] = [b, b.subarray(1, 3), new Uint8Array(2), [1], 'x', {}, null, 5]
function probe(v: any, C: any): boolean {
    return v instanceof C
}
function line(): string {
    return vals.map((v) => String(probe(v, Buffer))).join()
}
console.log(line())
try {
    Object.defineProperty(Buffer, Symbol.hasInstance, { value: () => false, configurable: true })
    console.log('planted')
} catch (e) {
    console.log('refused ' + String(e))
}
try {
    console.log(line())
} catch (e) {
    console.log('threw ' + String(e))
}
