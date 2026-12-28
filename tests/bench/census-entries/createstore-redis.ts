// zapo's createStore with the real redis store package over a live client (a plain options object throws on main, a separate defect):
// does store.destroy() run the backend's destroy, and once per backend.
import { createRedisStore } from '@zapo-js/store-redis'
import Redis from 'ioredis'
import { createStore } from 'zapo-js'

const providers = {
    auth: 'a', signal: 'a', preKey: 'a', session: 'a', identity: 'a', senderKey: 'a', appState: 'a',
    messages: 'a', threads: 'a', contacts: 'a', privacyToken: 'a'
} as const
const both = { ...providers, preKey: 'b' } as const

async function main(): Promise<void> {
    const client = new Redis({ host: '127.0.0.1', port: 6379 })
    console.log('ping', await client.ping())
    for (const names of [1, 2]) {
        const backend = createRedisStore({ redis: client })
        let ran = 0
        const counted = {
            ...backend,
            destroy: async (): Promise<void> => {
                ran++
                await backend.destroy()
            }
        }
        const store =
            names === 1
                ? createStore({ backends: { a: counted }, providers })
                : createStore({ backends: { a: counted, b: counted }, providers: both })
        await store.destroy()
        console.log('names', names, 'destroys', ran)
    }
    await client.quit()
}

void main().then(() => process.exit(0))
