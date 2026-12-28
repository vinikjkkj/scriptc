async function wrap(query: (n: number) => Promise<string>): Promise<string> {
  try {
    return await query(1)
  } catch (error) {
    throw error as Error
  }
}

async function main(): Promise<void> {
  try {
    await wrap(async () => { throw new Error('x') })
  } catch (e) {
    console.log('rejected', (e as Error).message)
  }
  console.log('done')
}
main()
