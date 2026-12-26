// An async generator that returns a promise adopts it before it finishes.
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const log: string[] = []
async function work(t: string): Promise<void> { await sleep(5); log.push('work ' + t) }
async function* gen(): AsyncGenerator<number, void> { yield 1; return work('gen') }
async function main(): Promise<void> {
    for await (const v of gen()) log.push('got ' + String(v))
    log.push('after')
    await sleep(20)
    console.log(log.join(' | '))
}
void main()
