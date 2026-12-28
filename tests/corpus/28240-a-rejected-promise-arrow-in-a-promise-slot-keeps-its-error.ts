// `() => Promise.reject(e)` handed to a Promise<T> slot: written in place, and declared first then passed.
interface Reply { id: string }
type Query = (tag: string) => Promise<Reply>

async function ask(query: Query, tag: string): Promise<void> {
  try {
    console.log((await query(tag)).id)
  } catch (e) {
    console.log(tag, (e as Error).message)
  }
}

async function main(): Promise<void> {
  await ask(() => Promise.reject(new Error('inline')), 'a')
  const refuse = () => Promise.reject(new Error('declared'))
  await ask(refuse, 'b')
  const settled = await Promise.allSettled([refuse()])
  console.log(settled[0]!.status)
  console.log('done')
}

main()
