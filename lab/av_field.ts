class Client {
  declare get: (key: string) => string
  constructor() {
    this.get = (key) => 'client:' + key
  }
}
interface Options {
  host: string
}
function isClient(value: Client | Options): value is Client {
  return typeof (value as Client).get === 'function'
}
console.log('start')
console.log(isClient(new Client()), isClient({ host: 'h' }))
