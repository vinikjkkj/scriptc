interface Commands {
  get(key: string): string
}
interface Client extends Commands {}
class Client {
  name = 'client'
}
Client.prototype.get = function (this: Client, key: string): string {
  return this.name + ':' + key
}
interface Options {
  host: string
}
function isClient(value: Client | Options): value is Client {
  return typeof (value as Client).get === 'function'
}
console.log('start')
console.log(isClient(new Client()), isClient({ host: 'h' }))
const client = new Client()
console.log(client.get('k'))
