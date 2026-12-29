// A type assertion does nothing at run time: a member read through `(v as T)` comes off the value that is there, and is undefined
// where that value has none.
class Client {
  name = 'client'
  size = 7
  get upper(): string {
    return this.name.toUpperCase()
  }
  get(key: string): string {
    return this.name + ':' + key
  }
}
interface Options {
  host: string
  size?: string
  port?: number
}
interface Pool {
  execute(sql: string): string
}
interface PoolOptions {
  host?: string
}
function isClient(value: Client | Options): value is Client {
  return typeof (value as Client).get === 'function'
}
function make(value: Client | Options): string {
  const client = isClient(value) ? value : new Client()
  return client.get('k')
}
function isPool(value: Pool | PoolOptions): value is Pool {
  return typeof (value as Pool).execute === 'function'
}
function createPool(options: PoolOptions): Pool {
  return { execute: (sql) => (options.host ?? '?') + '>' + sql }
}
function run(value: Pool | PoolOptions): string {
  const pool = isPool(value) ? value : createPool(value)
  return pool.execute('select')
}
function read(value: Client | Options): void {
  console.log((value as Client).size, typeof (value as Client).size)
  console.log((value as Client).upper, typeof (value as Client).upper)
  console.log((value as Options).host, typeof (value as Options).host)
  console.log(`[${(value as Client)['name']}]`, typeof (value as Client)['name'])
  if ((value as Client).upper) console.log('has upper')
  if (!(value as Options).host) console.log('no host')
}
function call(value: Client | Options): void {
  try {
    console.log((value as Client).get('y'))
  } catch (error) {
    console.log((error as Error).constructor.name)
  }
}
function nullable(value: Client | null): void {
  console.log(typeof (value as Client | null)?.name)
  try {
    console.log(typeof (value as Client).name)
  } catch (error) {
    console.log((error as Error).constructor.name)
  }
}
console.log(isClient(new Client()), isClient({ host: 'h' }))
console.log(make(new Client()), make({ host: 'h', port: 1 }))
const given: Pool = createPool({ host: 'given' })
console.log(isPool(given), isPool({ host: 'h' }))
console.log(run(given), run({ host: 'plain' }))
read(new Client())
read({ size: 'big', host: 'h' })
call(new Client())
call({ host: 'h' })
nullable(new Client())
nullable(null)
// A member of union type: the comparison must answer from the value too, not take the asserted arm out of it first.
class Holder {
  get: ((key: string) => string) | undefined = (key: string): string => 'holder:' + key
}
function isHolder(value: Holder | Options): value is Holder {
  return typeof (value as Holder).get === 'function'
}
function lacksGet(value: Holder | Options): boolean {
  return typeof (value as Holder).get !== 'function'
}
console.log(isHolder(new Holder()), isHolder({ host: 'h' }))
console.log(lacksGet(new Holder()), lacksGet({ host: 'h' }))
