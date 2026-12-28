import assert from 'node:assert/strict'

async function main(): Promise<void> {
  await assert.rejects(async () => { throw new Error('x') }, /x/)
  console.log('done')
}
main()
