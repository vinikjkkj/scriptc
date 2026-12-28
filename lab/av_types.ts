class Client {
  size = 7
  label = 'client'
  get upper(): string {
    return this.label.toUpperCase()
  }
}
interface Options {
  size?: string
  host: string
}
function read(value: Client | Options): void {
  console.log((value as Client).size, typeof (value as Client).size)
  console.log((value as Client).upper, typeof (value as Client).upper)
  console.log((value as Options).host, typeof (value as Options).host)
  console.log((value as Client)['label'], typeof (value as Client)['label'])
}
console.log('start')
read(new Client())
read({ size: 'big', host: 'h' })
