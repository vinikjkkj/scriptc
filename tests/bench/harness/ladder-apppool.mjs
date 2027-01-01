/* ladder-apppool.mjs (mysql, the default; PLAIN_POOL=1 skips it): build the mysql pool the way the REST application builds it, through
 * @zapo-js/store-mysql's createMysqlPool (which installs a typeCast and sets maxPreparedStatements 100) with ten connections, instead of a raw
 * mysql2 pool with sixteen, no typeCast and the library's 16000. Both the compiled and the Node arms run the patched source. argv[2] = bench dir. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const f = join(process.argv[2], '_store-factory.ts'); let t = readFileSync(f, 'utf8')
const literal = /const rawPool = mysql\.createPool\(\{[^}]*\}\)/g
if ((t.match(literal) ?? []).length !== 1) { console.error('apppool: pool literal not found exactly once'); process.exit(4) }
t = t.replace(literal, 'const rawPool = createMysqlPool({\n        host,\n        port,\n        user,\n        password,\n        database,\n        connectionLimit: 10,\n        waitForConnections: true,\n        disableEval: true\n    })')
const imp = `const { createMysqlStore } = await import('@zapo-js/store-mysql')`
if (t.split(imp).length !== 2) { console.error('apppool: store import not found exactly once'); process.exit(5) }
writeFileSync(f, t.replace(imp, `const { createMysqlStore, createMysqlPool } = await import('@zapo-js/store-mysql')`)); console.log('apppool applied')
