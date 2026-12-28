import assert from 'node:assert/strict'

function num(v: number): number | undefined { return v < 0 ? undefined : v }
const n = num(5)
assert(n !== 0)
assert.strictEqual(typeof n, 'number')
assert.strictEqual(n, 5)
console.log(n + 1)
