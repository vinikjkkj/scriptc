class Client {
  name = 'client'
  get(key: string): string {
    return this.name + ':' + key
  }
}
interface Options {
  host: string
  port?: number
}
function isClient(value: Client | Options): value is Client {
  return typeof (value as Client).get === 'function'
}
function make(value: Client | Options): string {
  const client = isClient(value) ? value : new Client()
  return client.get('k')
}
console.log('start')
console.log(isClient(new Client()), isClient({ host: 'h' }))
console.log(make(new Client()), make({ host: 'h', port: 1 }))
