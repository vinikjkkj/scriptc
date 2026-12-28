interface Pool {
  execute(sql: string): string
  end(): void
}
interface PoolOptions {
  host?: string
  port?: number
}
function isPool(value: Pool | PoolOptions): value is Pool {
  return typeof (value as Pool).execute === 'function'
}
function createPool(options: PoolOptions): Pool {
  return { execute: (sql) => (options.host ?? '?') + '>' + sql, end: () => {} }
}
function run(value: Pool | PoolOptions): string {
  const pool = isPool(value) ? value : createPool(value)
  return pool.execute('select')
}
const given: Pool = createPool({ host: 'given' })
console.log('start')
console.log(isPool(given), isPool({ host: 'h' }))
console.log(run(given), run({ host: 'plain', port: 3306 }))
