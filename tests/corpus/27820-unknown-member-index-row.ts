interface Row extends Record<string, unknown> {
  readonly name: unknown
  readonly device: unknown
  readonly note?: unknown
}
interface Store {
  all<T extends Record<string, unknown>>(rows: unknown): readonly T[]
}
function makeStore(): Store {
  return {
    all<T extends Record<string, unknown>>(rows: unknown): readonly T[] {
      return Array.isArray(rows) ? (rows as readonly T[]) : []
    },
  }
}
const store = makeStore()
const source: Record<string, unknown>[] = [
  { name: 'a', device: 1, extra: true },
  { name: 'b', device: 2 },
]
const loose = source as readonly Record<string, unknown>[]
const rows = loose as readonly Row[]
console.log(rows.length, rows[0] === loose[0], rows[0]!.name, rows[1]!.device, rows[1]!.note)
loose[0]!['name'] = 'changed'
loose[1]!['late'] = 3
console.log(rows[0]!.name, rows[1]!['late'], Object.keys(rows[1]!).join())
console.log(JSON.stringify(rows), 'note' in rows[0]!, 'device' in rows[0]!)
for (const row of store.all<Row>([{ name: 'c', device: 3, note: 'n' }])) {
  const { name, device, note } = row
  console.log(name, device, note, Object.keys(row).join(), JSON.stringify({ ...row }))
}
function show(row: Row): string {
  return `${String(row.name)}:${String(row.device)}:${String(row.note)}`
}
const literal: Row = { name: 'd', device: 4 }
console.log(show(literal), show(rows[0]!), Object.keys(literal).join())
const held = new Map<string, Row>()
for (const row of rows) held.set(String(row.name), row)
console.log(held.get('changed') === loose[0], held.size)
