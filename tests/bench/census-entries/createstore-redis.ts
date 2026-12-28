// zapo's createStore with the real redis store package: does store.destroy() run the backend's destroy, and once per backend.
import { createRedisStore } from '@zapo-js/store-redis'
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
    const backend = createRedisStore({ redis: { host: '127.0.0.1', port: 6379 } })
    console.log('before', await alive(() => backend.redis.ping()))
    const store = createStore({ backends: { a: backend }, providers })
    await store.destroy()
    console.log('backend destroy ran', (await alive(() => backend.redis.ping())) === 'closed')
}

async function twice(): Promise<void> {
    const backend = createRedisStore({ redis: { host: '127.0.0.1', port: 6379 } })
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
