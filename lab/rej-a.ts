import assert from 'node:assert/strict'

async function wrap(query: (n: number) => Promise<string>): Promise<string> {
  try {
    return await query(1)
  } catch (error) {
    const e = error instanceof Error ? error : new Error(String(error))
    console.log('caught', e.message)
    throw e
  }
}

async function main(): Promise<void> {
  await assert.rejects(() => wrap(async () => { throw new Error('x') }), /x/)
  console.log('done')
}
main()
