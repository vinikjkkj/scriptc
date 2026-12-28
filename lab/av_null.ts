class Client {
  name = 'client'
}
function read(value: Client | null): void {
  try {
    console.log((value as Client).name)
  } catch (error) {
    console.log((error as Error).constructor.name)
  }
  try {
    console.log(typeof (value as Client).name)
  } catch (error) {
    console.log((error as Error).constructor.name)
  }
}
console.log('start')
read(new Client())
read(null)
