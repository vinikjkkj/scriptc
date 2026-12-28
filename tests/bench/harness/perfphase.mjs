// lab/dynmysql: perfphase.mjs PHASE STORE node|label:binary... One run per arm with perf recording only between [phase-begin] PHASE and
// [phase-end] PHASE. Every sample is charged twice: to a LAYER (the innermost frame of the stack that belongs to the application or a
// library) and to a KIND (what the leaf itself does). Printed in seconds of CPU, so that two stores and two lanes subtract.
import { spawn, spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
const ROOT = process.env.BENCH_DIR, NODE = process.env.BENCH_NODE || 'node', TREE = process.env.TREE, W = process.env.BENCH_WORK
const HZ = 499
const [phase, store, ...arms] = process.argv.slice(2)

/* compiled lane: class names decide the layer of a module (sc_..._m<id>_<Class>_...), and every function of that module follows */
const CLASS_LAYERS = [
  ['mysql2: parse and rows', /^(Packet|PacketParser|TextRow|BinaryRow|ColumnDefinition|ResultSetHeader|StringParser)$/],
  ['mysql2: execute, commands, pool', /^(Execute|Query|Prepare|Command|CloseStatement|Connection|BaseConnection|PromiseConnection|PromisePoolConnection|BasePool|Pool|PromisePool|PoolConnection|PreparedStatementInfo|ConnectionConfig)$/],
  ['store-mysql', /^(Wa\w*MysqlStore|BaseMysqlStore)$/],
  ['write-behind', /^(BackgroundQueue|WriteBehindPersistence|BoundedTaskQueue)$/],
  ['stores: memory', /^Wa\w*MemoryStore$/],
  ['signal', /^(Signal\w+|SenderKey\w+|SessionCipher|RatchetState)$/],
  ['client: messages, devices, retry', /^(WaMessage\w*(Client|Coordinator)|WaClient|WaFanout\w*|WaRetry\w*|SignalDeviceSyncApi|WaGroup\w*|WaDevice\w*)$/],
  ['fake server (bench peer)', /^(Fake\w+|WaFake\w+|Scenario)$/],
]
const KINDS = [
  ['record copies', /dyn_assign|dynproj|spread|obj_copy|obj_clone/],
  ['dyn property read/write', /scr_dyn_(obj_get|obj_key_get|obj_put|key_set|key_get|member_get|idx_get|objinst)|sc_dyn_key_get|member_strict_eq/],
  ['allocation', /alloc|^malloc|^calloc|^realloc|_int_malloc|_int_free|^cfree|^free$|unlink_chunk|malloc_consolidate/],
  ['retain/release', /retain|release/],
  ['cycle collector', /scr_cyc_/],
  ['promises and loop', /promise|microtask|scr_loop|scr_tick|epoll|scr_timer|await|async/i],
  ['strings and bytes', /scr_str|scr_bytes|utf8|memcpy|memmove|memset|memcmp|strlen|strcmp/],
  ['crypto', /^fe_|x25519|feMul|feSq|x4_|sha\d|aes|EVP_|gcm|hmac|curve|ed25519|montgomery|edwards/i],
]
const kindOf = (leaf, dso) => (/kallsyms|vmlinux|\[kernel/.test(dso) ? 'kernel' : (KINDS.find(([, re]) => re.test(leaf))?.[0] ?? (/v8::|Builtins_/.test(leaf) ? (/Scavenge|Mark|Sweep|Heap|Evacuat|GC/.test(leaf) ? 'collector (v8)' : 'v8 runtime') : /^sc_/.test(leaf) ? 'compiled code itself' : 'other')))
const modLayer = new Map()
function learnModules(bin) {
  modLayer.clear()
  const r = spawnSync('nm', ['--defined-only', bin], { encoding: 'utf8', maxBuffer: 1 << 28 })
  /* names carry `_x25` infixes and a generated class sits behind `__cx<N>_` (mysql2's compiled row parsers: _m436__cx4247_BinaryRow_next): both are
   * dropped before the class is read, or the parser's rows are booked to whoever called it */
  for (const m of r.stdout.replace(/_x25/g, '').matchAll(/ [tT] sc_\S*?_m(\d+)_+(?:cx\d+_)?([A-Z][A-Za-z0-9]*)_/g)) {
    const hit = CLASS_LAYERS.find(([, re]) => re.test(m[2]))
    if (hit && !modLayer.has(m[1])) modLayer.set(m[1], hit[0])
  }
}
function layerCompiled(frames) {
  let firstModule = null
  for (const f of frames) {
    const m = /_m(\d+)_/.exec(f.sym)
    if (!m || !f.sym.startsWith('sc_')) continue
    if (modLayer.has(m[1])) return modLayer.get(m[1])
    firstModule ??= m[1]
  }
  return firstModule === null ? '(no compiled frame)' : `module m${firstModule}`
}
const NODE_LAYERS = [
  ['mysql2: parse and rows', /mysql2\/lib\/(packets|parsers)/],
  ['mysql2: execute, commands, pool', /mysql2\//],
  ['store-mysql', /store-mysql\//],
  ['write-behind', /WriteBehind|BackgroundQueue|BoundedTaskQueue/],
  ['stores: memory', /providers\/memory|\/memory\/[\w.-]*store/i],
  ['signal', /\/signal\//],
  ['client: messages, devices, retry', /\/src\/(client|message|retry)\//],
  ['fake server (bench peer)', /fake-server\//],
]
function layerNode(frames) {
  for (const f of frames) { const hit = NODE_LAYERS.find(([, re]) => re.test(f.sym)); if (hit) return hit[0] }
  return '(no JS frame of these)'
}

for (const a of arms) {
  const isNode = a === 'node'
  const label = isNode ? 'node' : a.slice(0, a.indexOf(':')), bin = isNode ? null : a.slice(a.indexOf(':') + 1)
  const data = `${W}/perf-${store}-${label}.data`
  if (store !== 'memory' && spawnSync(NODE, [`${ROOT}/harness/resetdb.mjs`, store], { stdio: 'inherit' }).status !== 0) process.exit(3)
  const cmd = isNode ? [NODE, '--perf-basic-prof', '--interpreted-frames-native-stack', '--import', 'tsx', `packages/fake-server/bench-messaging-${store}/messaging.bench.ts`] : [bin]
  let perf = null, done = null, began = 0, ms = 0
  const code = await new Promise((end) => {
    const p = spawn(cmd[0], cmd.slice(1), { cwd: TREE, env: { ...process.env, ZAPO_BENCH_STORE: store, ZAPO_BENCH_JSON: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
    let buf = ''
    p.stdout.on('data', (d) => {
      buf += d
      const l = buf.split('\n'); buf = l.pop()
      for (const x of l) {
        if (x === `[phase-begin] ${phase}`) {
          began = Date.now()
          perf = spawn('perf', ['record', '-F', String(HZ), isNode ? '--call-graph=fp' : '--call-graph=dwarf,16384', '-p', String(p.pid), '-o', data], { stdio: ['ignore', 'inherit', 'inherit'] })
          done = new Promise((r) => perf.on('close', r))
        } else if (x === `[phase-end] ${phase}` && perf) { ms = Date.now() - began; perf.kill('SIGINT') }
      }
    })
    p.on('close', end)
  })
  if (!perf) { console.log(`PHASE ${store} ${label} exit=${code}: phase ${phase} never began`); process.exit(4) }
  await done
  if (!isNode) learnModules(bin)
  const text = spawnSync('perf', ['script', '-i', data, '-F', 'comm,ip,sym,dso', '--no-inline'], { encoding: 'utf8', maxBuffer: 1 << 30 }).stdout
  const table = new Map(), layers = new Map(), kinds = new Map(), leaves = new Map()
  let n = 0
  writeFileSync(`${W}/result/perf-${store}-${label}.script.gz`, gzipSync(text))
  /* one sample is either a header line followed by its frames, or (no call chain) header and leaf on one line */
  const frameOf = (x) => { const m = /(?:^|\s)[0-9a-f]{4,16} (.*) \((.*)\)$/.exec(x); return m ? { sym: m[1], dso: m[2] } : null }
  let blocks = 0, oneLine = 0
  for (const block of text.split('\n\n')) {
    if (!block.trim()) continue
    blocks += 1
    const lines = block.split('\n')
    let frames = lines.slice(1).map(frameOf).filter(Boolean)
    if (!frames.length) { frames = [frameOf(lines[0])].filter(Boolean); oneLine += 1 }
    if (!frames.length) continue
    n += 1
    const layer = isNode ? layerNode(frames) : layerCompiled(frames)
    const kind = kindOf(frames[0].sym, frames[0].dso)
    const bump = (map, k) => map.set(k, (map.get(k) || 0) + 1)
    bump(layers, layer); bump(kinds, kind); bump(table, `${layer} | ${kind}`); bump(leaves, `${layer} | ${frames[0].sym.slice(0, 110)}`)
  }
  const s = (c) => (c / HZ).toFixed(2)
  console.log(`PHASE ${store} ${label} phase=${phase} exit=${code} wall_ms=${ms} samples=${n} cpu_s=${s(n)} blocks=${blocks} one_line=${oneLine} (perf attached)`)
  for (const [k, c] of [...layers].sort((x, y) => y[1] - x[1]).slice(0, 16)) console.log(`LAYER ${store} ${label} | ${k} | ${s(c)}`)
  for (const [k, c] of [...kinds].sort((x, y) => y[1] - x[1])) console.log(`KIND ${store} ${label} | ${k} | ${s(c)}`)
  for (const [k, c] of [...table].sort((x, y) => y[1] - x[1]).slice(0, 45)) console.log(`CROSS ${store} ${label} | ${k} | ${s(c)}`)
  for (const [k, c] of [...leaves].sort((x, y) => y[1] - x[1]).slice(0, 60)) console.log(`LEAF ${store} ${label} | ${k} | ${s(c)}`)
}
