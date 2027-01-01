// ids.mjs: after a messaging run, how many of the ids the fake server sent (ladder-uniqueids.mjs) the client stored.
// sent = ids written by the server, shared_ids = sent twice, own_ids = sent ids found in the store, missing = sent and not found.
// A store that lives in the client process (memory, or sqlite in memory) cannot be read from here: own_ids and missing are n/a.
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const req = createRequire(process.env.ZB_APP + '/package.json')
const env = process.env

async function stored(store) {
    if (store === 'mysql') {
        const c = await req('mysql2/promise').createConnection({ host: env.ZAPO_TEST_MYSQL_HOST, port: Number(env.ZAPO_TEST_MYSQL_PORT), user: 'root', password: env.ZAPO_TEST_MYSQL_PASSWORD ?? '' })
        const [t] = await c.query("SELECT TABLE_NAME t FROM information_schema.TABLES WHERE TABLE_SCHEMA='zapo_test' AND TABLE_NAME LIKE '%mailbox_messages'")
        const rows = t[0] ? (await c.query(`SELECT message_id m FROM zapo_test.\`${t[0].t}\``))[0] : []
        await c.end()
        return rows.map((r) => String(r.m))
    }
    if (store === 'postgres') {
        const { Client } = req('pg')
        const c = new Client({ host: env.ZAPO_TEST_PG_HOST, port: Number(env.ZAPO_TEST_PG_PORT), user: env.ZAPO_TEST_PG_USER, password: env.ZAPO_TEST_PG_PASSWORD, database: env.ZAPO_TEST_PG_DATABASE })
        await c.connect()
        const t = (await c.query("SELECT schemaname s, tablename t FROM pg_tables WHERE tablename LIKE '%mailbox_messages'")).rows[0]
        const rows = t ? (await c.query(`SELECT message_id m FROM "${t.s}"."${t.t}"`)).rows : []
        await c.end()
        return rows.map((r) => String(r.m))
    }
    if (store === 'redis') {
        const { Redis } = req('ioredis')
        const r = new Redis({ host: env.ZAPO_TEST_REDIS_HOST, port: Number(env.ZAPO_TEST_REDIS_PORT) })
        const ids = []
        let cursor = '0'
        do {
            const [next, keys] = await r.scan(cursor, 'MATCH', '*msg:*', 'COUNT', 1000)
            cursor = next
            for (const k of keys) if (!k.includes('msg:idx:')) ids.push(k.slice(k.lastIndexOf(':') + 1))
        } while (cursor !== '0')
        r.disconnect()
        return ids
    }
    return null
}

export async function countIds(store, idsFile) {
    let sent = []
    try { sent = readFileSync(idsFile, 'utf8').split('\n').filter(Boolean) } catch {}
    const unique = new Set(sent)
    let have = null
    try { have = await stored(store) } catch (e) { console.error(`ids: cannot read the ${store} store: ${e.message}`) }
    const found = have === null ? null : new Set(have)
    const own = found === null ? 'n/a' : [...unique].filter((id) => found.has(id)).length
    return `sent=${sent.length} own_ids=${own} shared_ids=${sent.length - unique.size} missing=${found === null ? 'n/a' : unique.size - own}`
}
