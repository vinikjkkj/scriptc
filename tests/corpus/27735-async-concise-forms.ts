// Which concise and block forms return their promise: declarations, methods, function expressions, conditionals and rejections.
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const log: string[] = []
async function work(t: string): Promise<void> { await sleep(5); log.push('work ' + t) }
async function num(): Promise<number> { await sleep(5); log.push('work num'); return 7 }
async function bad(): Promise<void> { await sleep(5); throw new Error('boom') }
async function decl(): Promise<void> { return work('decl') }
async function declTry(): Promise<void> { try { return work('try') } catch { log.push('no') } }
class K { async m(): Promise<void> { return work('method') } }
async function step(n: string, f: () => Promise<unknown>): Promise<void> {
    try { const v = await f(); log.push(n + ' done ' + String(v)) } catch (e) { log.push(n + ' caught ' + (e as Error).message) }
    await sleep(20)
    console.log(log.join(' | '))
    log.length = 0
}
async function main(): Promise<void> {
    await step('decl', () => decl())
    await step('declTry', () => declTry())
    await step('method', () => new K().m())
    await step('arrowExpr', async () => work('x'))
    await step('arrowBlock', async () => { return work('x') })
    await step('fnexpr', async function () { return work('x') })
    await step('arrowNum', async () => num())
    await step('arrowBad', async () => bad())
    await step('arrowCond', async () => (log.length > 100 ? undefined : work('cond')))
    await step('arrowThen', async () => sleep(5).then(() => { log.push('then') }))
    await step('arrowNewP', async () => new Promise<void>((r) => setTimeout(() => { log.push('timer'); r() }, 5)))
    await step('arrowAll', async () => Promise.all([work('1'), work('2')]))
}
void main()
