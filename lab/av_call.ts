class Client {
  name = 'client'
  get(key: string): string {
    return this.name + ':' + key
  }
}
interface Options {
  host: string
}
function call(value: Client | Options): void {
  try {
    console.log((value as Client).get('y'))
  } catch (error) {
    console.log((error as Error).constructor.name)
  }
}
console.log('start')
call(new Client())
call({ host: 'h' })
