// An async function that only throws is Promise<never>; handed to a Promise<T> slot, the caller sees its error, handled.
import assert from 'node:assert/strict'

interface Reply { id: string }
type Query = (tag: string, timeoutMs?: number) => Promise<Reply>

async function queryWithContext(query: Query, tag: string): Promise<Reply> {
  try {
    return await query(tag, 10)
  } catch (error) {
    const normalized = error instanceof Error ? error : new Error(String(error))
    console.log('failed', tag, normalized.message)
    throw normalized
  }
}

function sync(load: () => number): void {
  try {
    console.log(load())
  } catch (e) {
    console.log('sync', (e as Error).message)
  }
}

async function main(): Promise<void> {
  try {
    await queryWithContext(async () => { throw new Error('boom') }, 'a')
  } catch (e) {
    console.log('caught', (e as Error).message)
  }
  await assert.rejects(() => queryWithContext(async () => { throw new Error('again') }, 'b'), /again/)
  const late: Query = async () => {
    await new Promise<void>((r) => setTimeout(r, 1))
    throw new Error('late')
  }
  const results = await Promise.allSettled([queryWithContext(late, 'c'), late('d')])
  console.log(results.map((r) => (r.status === 'rejected' ? (r.reason as Error).message : 'ok')).join())
  sync(() => { throw new Error('plain') })
  console.log('done')
}

main()
