// LAB: login methods of pg / mysql2 in already built binaries, beside Node, through a proxy that records what the server asked for.
import net from 'node:net'
import { spawn, spawnSync } from 'node:child_process'
const [server, BIN] = process.argv.slice(2), TREE = process.env.TREE, NODE = process.env.BENCH_NODE || 'node'
const store = server === 'pg' ? 'postgres' : 'mysql', PORT = server === 'pg' ? 5432 : 3306, PROXY = PORT + 10000
const sh = (args, input) => { const r = spawnSync('docker', args, { input, encoding: 'utf8' }); if (r.status !== 0) throw new Error(args.join(' ') + ': ' + r.stderr); return r.stdout + r.stderr }
const sql = (q) => server === 'pg' ? sh(['exec', '-i', 'db', 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At'], q) : sh(['exec', '-i', 'db', 'mysql', '-uroot', '-pr', '-N'], q)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function ready() { for (let i = 0; i < 120; i++) { try { if (server === 'pg') sh(['exec', 'db', 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']); else sql('select 1;'); if (server === 'mysql') sh(['exec', 'db', 'mysqladmin', '-h127.0.0.1', '--protocol=tcp', '-uroot', '-pr', 'ping']); return } catch { await sleep(1000) } } throw new Error('server never ready') }
let conns = []
function watch(c) {
  let buf = Buffer.alloc(0), done = false
  return (d) => {
    if (done) return
    buf = Buffer.concat([buf, d])
    for (;;) {
      if (server === 'pg') {
        if (buf.length < 5) return
        const n = buf.readInt32BE(1) + 1; if (buf.length < n) return
        const t = String.fromCharCode(buf[0]), b = buf.subarray(5, n); buf = buf.subarray(n)
        if (t === 'R') { const code = b.readInt32BE(0); c.seq.push({ 0: 'Ok', 3: 'Cleartext', 5: 'MD5', 10: 'SASL', 11: 'SASLContinue', 12: 'SASLFinal' }[code] ?? 'R' + code); if (code === 10) c.seq[c.seq.length - 1] += '(' + b.subarray(4).toString().replace(/\0+$/, '').replace(/\0/g, ',') + ')' }
        else if (t === 'E') { c.seq.push('ERR ' + (b.toString().split('\0').find((f) => f[0] === 'M') ?? '').slice(1)); done = true }
        else if (t === 'Z') done = true
      } else {
        if (buf.length < 4) return
        const n = buf.readUIntLE(0, 3) + 4; if (buf.length < n) return
        const b = buf.subarray(4, n); buf = buf.subarray(n)
        if (b[0] === 10 && !c.greeted) { c.greeted = true; c.seq.push('greet:' + b.toString('latin1').replace(/\0$/, '').split('\0').pop()) }
        else if (b[0] === 0xfe) c.seq.push('switch:' + b.subarray(1, b.indexOf(0, 1)).toString())
        else if (b[0] === 0x01) c.seq.push(b.length === 2 && b[1] === 3 ? 'fast-auth-ok' : b.length === 2 && b[1] === 4 ? 'FULL-auth-required' : b.toString().includes('PUBLIC KEY') ? 'public-key' : 'more:' + b.length)
        else if (b[0] === 0x00) { c.seq.push('OK'); done = true }
        else if (b[0] === 0xff) { c.seq.push('ERR ' + b.readUInt16LE(1) + ' ' + b.subarray(9).toString()); done = true }
      }
    }
  }
}
const proxy = net.createServer((a) => {
  const c = { seq: [], greeted: false, first: null }; conns.push(c)
  const b = net.connect(PORT, '127.0.0.1'), w = watch(c)
  a.on('data', (d) => { if (c.first === null) c.first = server === 'pg' ? (d.length >= 8 && d.readInt32BE(4) === 80877103 ? 'TLS' : 'plain') : (d.readUInt32LE(4) & 0x800 ? 'TLS' : 'plain'); b.write(d) })
  b.on('data', (d) => { w(d); a.write(d) })
  a.on('error', () => {}); b.on('error', () => {}); a.on('close', () => b.end()); b.on('close', () => a.end())
})
await new Promise((r) => proxy.listen(PROXY, '127.0.0.1', r))
function launch(arm, user, password) {
  const e = { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1', ZAPO_BENCH_SCENARIOS: 'send_1to1,recv_1to1', ZAPO_BENCH_CONTACTS: '5', LAB_DIR: 'recv', LAB_PARITY: '1', LAB_COUNT: '5', LAB_WARM: '2', LAB_SETTLE_S: '1', LAB_GAP: '100', LAB_AFTER_S: '0', LAB_IDLE_S: '0' }
  const p = server === 'pg' ? 'PG' : 'MYSQL'
  Object.assign(e, { [`ZAPO_TEST_${p}_HOST`]: '127.0.0.1', [`ZAPO_TEST_${p}_PORT`]: String(PROXY), [`ZAPO_TEST_${p}_USER`]: user, [`ZAPO_TEST_${p}_PASSWORD`]: password, [`ZAPO_TEST_${p}_DATABASE`]: 'zapo_t' })
  const cmd = arm === 'node' ? [NODE, ['--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`]] : [BIN, []]
  return new Promise((res) => {
    const c = spawn(cmd[0], cmd[1], { cwd: TREE, env: e, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = '', timed = false
    c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (err += d))
    const t = setTimeout(() => { timed = true; c.kill('SIGKILL') }, 90000)
    c.on('close', (code, sig) => { clearTimeout(t); res({ code: timed ? 'TIMEOUT' : (code ?? sig), out, err }) })
  })
}
const CASES = server === 'pg'
  ? [['trust', 'u_trust', 'pw'], ['password', 'u_password', 'pw'], ['password WRONG', 'u_password', 'nope'], ['md5', 'u_md5', 'pw'], ['md5 WRONG', 'u_md5', 'nope'], ['scram', 'u_scram', 'pw'], ['scram WRONG', 'u_scram', 'nope']]
  : [['native', 'u_native', 'pw'], ['native WRONG', 'u_native', 'nope'], ['sha2 full', 'u_sha2', 'pw', 'restart'], ['sha2 fast', 'u_sha2', 'pw', 'warm'], ['sha2 WRONG', 'u_sha2', 'nope', 'restart'], ['sha256', 'u_sha256', 'pw'], ['sha256 WRONG', 'u_sha256', 'nope']]
await ready()
if (server === 'pg') {
  sql(`CREATE USER u_trust PASSWORD 'pw'; CREATE USER u_password PASSWORD 'pw'; CREATE USER u_scram PASSWORD 'pw'; SET password_encryption='md5'; CREATE USER u_md5 PASSWORD 'pw';`)
  const hba = ['local all all trust', 'host all u_trust all trust', 'host all u_password all password', 'host all u_md5 all md5', 'host all u_scram all scram-sha-256', 'host all all all scram-sha-256', ''].join('\n')
  sh(['exec', '-i', 'db', 'sh', '-c', 'cat > "$PGDATA/pg_hba.conf"'], hba); sql('select pg_reload_conf();')
  console.log('CATALOG', sql("select usename, left(passwd, 6) from pg_shadow where usename like 'u\\_%' order by 1;").replace(/\n/g, ' '))
} else {
  for (const [u, p] of [['u_native', 'mysql_native_password'], ['u_sha2', 'caching_sha2_password'], ['u_sha256', 'sha256_password']]) sql(`CREATE USER ${u}@'%' IDENTIFIED WITH ${p} BY 'pw'; GRANT ALL ON zapo_t.* TO ${u}@'%';`)
  console.log('CATALOG', sql("select user, plugin from mysql.user where user like 'u\\_%' order by 1;").replace(/\s+/g, ' '))
}
const rows = []
for (const [name, user, password, pre] of CASES) {
  for (const arm of ['node', 'compiled']) {
    if (pre === 'restart') { sh(['restart', 'db']); await ready() }
    sql('DROP DATABASE IF EXISTS zapo_t;'); sql(server === 'pg' ? `CREATE DATABASE zapo_t OWNER ${user};` : 'CREATE DATABASE zapo_t;')
    if (pre === 'warm') sh(['exec', 'db', 'mysql', '-h127.0.0.1', '--protocol=tcp', '--ssl-mode=DISABLED', '--get-server-public-key', `-u${user}`, `-p${password}`, '-e', 'select 1'])
    conns = []
    const since = new Date().toISOString(); await sleep(50)
    const r = await launch(arm, user, password)
    await sleep(500)
    const seqs = {}; for (const c of conns) { const k = c.first + ' ' + c.seq.join(' > '); seqs[k] = (seqs[k] ?? 0) + 1 }
    const parity = (r.out.match(/^PARITY .*$/m) ?? ['no PARITY line'])[0]
    const errors = [...new Set((r.out + '\n' + r.err).split('\n').filter((l) => /password authentication failed|Access denied|^\s*(\w*Error|error|Uncaught|TypeError|RangeError)\b|expected .* at \$|code: '/.test(l)).map((l) => l.trim().slice(0, 220)))].slice(0, 8)
    const log = server === 'pg' ? sh(['logs', '--since', since, 'db']).split('\n').filter((l) => /connection authenticated|authentication failed/.test(l)).map((l) => l.replace(/^.*?(LOG|FATAL|DETAIL):\s+/, '$1 ').replace(/pg_hba\.conf:/, 'hba:')) : []
    const logc = {}; for (const l of log) logc[l] = (logc[l] ?? 0) + 1
    const printed = r.err.split('\n').filter((l) => /^  [A-Za-z_]+:/.test(l)).join('\n') // the property block: the header and the frames differ because there is no JS stack
    rows.push({ name, arm, code: r.code, parity, errors, seqs, log: logc, printed })
    if (name.includes('WRONG')) console.log('  PRINTED ' + JSON.stringify(printed))
    console.log(`\n### ${name} | ${arm} | exit ${r.code} | ${parity}`)
    for (const [k, n] of Object.entries(seqs)) console.log(`  wire x${n}: ${k}`)
    for (const [k, n] of Object.entries(logc)) console.log(`  server log x${n}: ${k}`)
    for (const l of errors) console.log(`  error: ${l}`)
    if (r.code !== 0 || name.includes('WRONG')) console.log('  stderr tail:\n' + r.err.split('\n').slice(-25).map((l) => '    ' + l.slice(0, 250)).join('\n') + '\n  stdout tail:\n' + r.out.split('\n').slice(-6).map((l) => '    ' + l.slice(0, 250)).join('\n'))
  }
}
console.log('\n=== SUMMARY (case | exit node/compiled | parity same | wire kinds same | errors same)')
for (let i = 0; i < rows.length; i += 2) {
  const [a, b] = [rows[i], rows[i + 1]], keys = (o) => Object.keys(o).sort().join(' ;; ')
  console.log(`${a.name} | ${a.code}/${b.code} | ${a.parity === b.parity ? 'SAME' : 'DIFF'} | ${keys(a.seqs) === keys(b.seqs) ? 'SAME' : 'DIFF'} | ${a.errors.join('|') === b.errors.join('|') ? 'SAME' : 'DIFF'} | stderr without stack ${a.printed === b.printed ? 'SAME' : 'DIFF'}`)
}
proxy.close(); process.exit(0)
