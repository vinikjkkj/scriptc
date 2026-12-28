// zapo's createStore with the real redis store package built from plain connection options, the form its documentation shows.
import { createRedisStore } from '@zapo-js/store-redis'
import { createStore } from 'zapo-js'

const providers = {
    auth: 'a', signal: 'a', preKey: 'a', session: 'a', identity: 'a', senderKey: 'a', appState: 'a',
    messages: 'a', threads: 'a', contacts: 'a', privacyToken: 'a'
} as const

async function main(): Promise<void> {
    console.log('start')
    const backend = createRedisStore({ redis: { host: '127.0.0.1', port: 6379 } })
    console.log('built', await backend.redis.ping())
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
