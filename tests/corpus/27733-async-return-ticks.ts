// return p costs two turns more than a plain settle, for a promise, a union holding one and an any holding one; other values cost none.
const log: string[] = []
const done: Promise<void> = Promise.resolve()
async function retDyn(x: any): Promise<void> { return x }
async function retUnion(x: void | Promise<void>): Promise<void> { return x }
async function retPromise(x: Promise<void>): Promise<void> { return x }
async function order(n: string, f: () => Promise<void>): Promise<void> {
    const seen: string[] = []
    const p = f().then(() => { seen.push(n) })
    const tick = Promise.resolve().then(() => { seen.push('1') }).then(() => { seen.push('2') }).then(() => { seen.push('3') }).then(() => { seen.push('4') }).then(() => { seen.push('5') })
    await p
    await tick
    console.log(seen.join(''))
}
async function main(): Promise<void> {
    await order('promise', () => retPromise(done))
    await order('concise', async () => done)
    await order('union', () => retUnion(done))
    await order('unionUndef', () => retUnion(undefined))
    await order('dynPromise', () => retDyn(done))
    await order('dynNumber', () => retDyn(1))
    await order('dynObject', () => retDyn({ a: 1 }))
    await order('dynUndef', () => retDyn(undefined))
    await order('dynConcise', async (): Promise<void> => JSON.parse('1'))
    await order('void', async () => void done)
}
void main()
