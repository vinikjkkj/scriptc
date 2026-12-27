// lab/dynmysql: one INSERT of 8 parameters of one kind, N times, through mysql2 execute. KIND picks the column type and value.
import mysql from 'mysql2/promise'

const KINDS: Record<string, [string, unknown]> = {
    none: ['INT', null],
    int: ['BIGINT', 1234567],
    double: ['DOUBLE', 1.5],
    str16: ['VARCHAR(64)', 'abcdefghijklmnop'],
    str4k: ['TEXT', 'a'.repeat(4096)],
    buf32: ['BLOB', Buffer.alloc(32, 7)],
    buf8k: ['BLOB', Buffer.alloc(8192, 7)],
    u8a32: ['BLOB', new Uint8Array(32)]
}

async function main(): Promise<void> {
    const kind = process.env.KIND ?? 'none'
    const n = Number(process.env.N ?? '400')
    const entry = KINDS[kind]
    if (entry === undefined) throw new Error(`unknown kind ${kind}`)
    const [type, value] = entry
    const conn = await mysql.createConnection({ host: process.env.ZAPO_TEST_MYSQL_HOST ?? '127.0.0.1', port: Number(process.env.ZAPO_TEST_MYSQL_PORT ?? '3306'), user: 'root', password: process.env.ZAPO_TEST_MYSQL_PASSWORD ?? '', database: process.env.ZAPO_TEST_MYSQL_DATABASE ?? 'zapo_test' })
    const cols = [0, 1, 2, 3, 4, 5, 6, 7]
    await conn.query(`DROP TABLE IF EXISTS p_${kind}`)
    await conn.query(`CREATE TABLE p_${kind} (${cols.map((i) => `c${i} ${type} NULL`).join(', ')}) ENGINE=BLACKHOLE`)
    const params = cols.map(() => value)
    const sql = `INSERT INTO p_${kind} VALUES (${cols.map(() => '?').join(',')})`
    for (let i = 0; i < n; i++) await conn.execute(sql, params as never)
    console.log(`MICRO ${kind} ${n} ok`)
    await conn.end()
}

void main()
