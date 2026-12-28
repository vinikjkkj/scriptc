// zapo's createStore with the real mysql store package: does store.destroy() run the backend's destroy, and once per backend.
import { createMysqlStore } from '@zapo-js/store-mysql'
import { createStore } from 'zapo-js'

const providers = {
    auth: 'a', signal: 'a', preKey: 'a', session: 'a', identity: 'a', senderKey: 'a', appState: 'a',
    messages: 'a', threads: 'a', contacts: 'a', privacyToken: 'a'
} as const
const both = { ...providers, preKey: 'b' } as const

async function alive(query: () => Promise<unknown>): Promise<string> {
    try {
        await query()
        return 'open'
    } catch {
        return 'closed'
    }
}

async function plain(): Promise<void> {
    const backend = createMysqlStore({ pool: { host: '127.0.0.1', port: 3306, user: 'root', password: '', database: 'zapo_test' } })
    console.log('before', await alive(() => backend.pool.query('SELECT 1')))
    const store = createStore({ backends: { a: backend }, providers })
    await store.destroy()
    console.log('backend destroy ran', (await alive(() => backend.pool.query('SELECT 1'))) === 'closed')
}

async function twice(): Promise<void> {
    const backend = createMysqlStore({ pool: { host: '127.0.0.1', port: 3306, user: 'root', password: '', database: 'zapo_test' } })
    let ran = 0
    const counted = {
        ...backend,
        destroy: async (): Promise<void> => {
            ran++
            await backend.destroy()
        }
    }
    const store = createStore({ backends: { a: counted, b: counted }, providers: both })
    await store.destroy()
    console.log('destroys for one backend under two names', ran)
}

void plain().then(twice).then(() => process.exit(0))
