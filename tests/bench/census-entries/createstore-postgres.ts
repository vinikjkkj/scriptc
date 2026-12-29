// zapo's createStore with one real postgres backend: create the store, connect, destroy.
import { createPostgresStore } from '@zapo-js/store-postgres'
import { createStore } from 'zapo-js'

const providers = {
    auth: 'a', signal: 'a', preKey: 'a', session: 'a', identity: 'a', senderKey: 'a', appState: 'a',
    messages: 'a', threads: 'a', contacts: 'a', privacyToken: 'a'
} as const

async function main(): Promise<void> {
    const backend = createPostgresStore({ pool: { host: '127.0.0.1', port: 5432, user: 'postgres', password: 'x', database: 'postgres' } })
    await backend.pool.query('SELECT 1')
    console.log('connected')
    let ran = 0
    const counted = {
        ...backend,
        destroy: async (): Promise<void> => {
            ran++
            await backend.destroy()
        }
    }
    const store = createStore({ backends: { a: counted }, providers })
    await store.destroy()
    console.log('destroys', ran)
}

void main().then(() => process.exit(0))
