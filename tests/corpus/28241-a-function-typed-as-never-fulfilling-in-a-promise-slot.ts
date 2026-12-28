// A function declared Promise<never> passed where Promise<T> is wanted: a mock, a default handler, a callback of a user.
interface Reply { id: string }
type Query = (tag: string) => Promise<Reply>

function failing(tag: string): Promise<never> {
  return Promise.reject(new Error('no route for ' + tag))
}

async function failingLater(tag: string): Promise<never> {
  await new Promise<void>((r) => setTimeout(r, 1))
  throw new Error('gave up on ' + tag)
}

class Client {
  private readonly query: Query
  constructor(query: Query = failing) {
    this.query = query
  }
  async send(tag: string): Promise<string> {
    try {
      return (await this.query(tag)).id
    } catch (e) {
      return (e as Error).message
    }
  }
}

const mock: { query: (tag: string) => Promise<never> } = { query: failingLater }

async function main(): Promise<void> {
  console.log(await new Client().send('a'))
  console.log(await new Client(failingLater).send('b'))
  console.log(await new Client(mock.query).send('c'))
  console.log(await new Client(async (tag) => ({ id: 'ok ' + tag })).send('d'))
}

main()
