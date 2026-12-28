// assert's equality forms where the two static types differ and one side is a primitive: every pass and every failure
// answers as Node does.
import assert from 'node:assert/strict'

interface Row { id: string; count: number | undefined; note: string | null; tags: string[] }

const rows: Row[] = [{ id: 'a', count: 2, note: null, tags: ['x'] }]

function find(id: string): Row | undefined {
  return rows.find((r) => r.id === id)
}

function num(v: number): number | undefined { return v < 0 ? undefined : v }
function text(v: string): string | null | undefined { return v === 'n' ? null : v === 'u' ? undefined : v }
function flag(v: number): boolean | undefined { return v === 0 ? undefined : v > 0 }

function check(name: string, run: () => void): void {
  try {
    run()
    console.log(name, 'equal')
  } catch (e) {
    console.log(name, 'threw', (e as Error).name)
  }
}

check('num', () => assert.strictEqual(num(1), 1))
check('num-wrong', () => assert.strictEqual(num(1), 2))
check('num-undef', () => assert.strictEqual(num(-1), undefined))
check('num-undef-wrong', () => assert.strictEqual(num(1), undefined))
check('num-nan', () => assert.strictEqual(num(Number.NaN), Number.NaN))
check('num-negzero', () => assert.strictEqual(num(0), -0))
check('text', () => assert.strictEqual(text('t'), 't'))
check('text-null', () => assert.strictEqual(text('n'), null))
check('text-null-undef', () => assert.strictEqual(text('n'), undefined))
check('text-undef', () => assert.strictEqual(text('u'), undefined))
check('flag', () => assert.strictEqual(flag(1), true))
check('flag-wrong', () => assert.strictEqual(flag(-1), true))
check('not', () => assert.notStrictEqual(num(1), undefined))
check('not-wrong', () => assert.notStrictEqual(num(-1), undefined))
check('both', () => assert.strictEqual(num(3), num(3)))
check('both-wrong', () => assert.strictEqual(text('n'), text('u')))
check('record-undef', () => assert.strictEqual(find('zz'), undefined))
check('record-undef-wrong', () => assert.strictEqual(find('a'), undefined))
check('record-not-undef', () => assert.notStrictEqual(find('a'), undefined))
check('field', () => assert.strictEqual(find('a')?.count, 2))
check('field-null', () => assert.strictEqual(find('a')?.note, null))
check('deep-num', () => assert.deepStrictEqual(num(1), 1))
check('deep-record-undef', () => assert.deepStrictEqual(find('zz'), undefined))
