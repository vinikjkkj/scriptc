// closelog.mjs: Node-only preload (NODE_OPTIONS=--import) for the bench's client and fake-server processes. It logs, to stderr, every
// WebSocket close with its side, code, reason, the age of the last message each way and of the last ping/pong, and every event-loop stall.
import { createRequire } from 'node:module'
import { join } from 'node:path'
Error.stackTraceLimit = 40
const t0 = Date.now()
const who = `${(process.argv[1] ?? '').split(/[\\/]/).pop()}#${process.pid}`
const log = (m) => process.stderr.write(`CLOSELOG +${Date.now() - t0}ms ${who} ${m}\n`)
let last = Date.now()
setInterval(() => {
  const now = Date.now()
  if (now - last > 3000) log(`event loop stalled ${now - last - 1000}ms`)
  last = now
}, 1000).unref()
const stamps = new WeakMap()
const stamp = (s) => stamps.get(s) ?? stamps.set(s, {}).get(s)
const ages = (s) => Object.entries(stamp(s)).map(([k, v]) => `last_${k}=${Date.now() - v}ms_ago`).join(' ') || 'no_traffic'
const caller = () => (new Error().stack ?? '').split('\n').slice(3, 24).map((l) => l.trim()).join(' | ')

const Native = globalThis.WebSocket
if (Native) {
  globalThis.WebSocket = class extends Native {
    constructor(...a) {
      super(...a)
      this.addEventListener('message', () => { stamp(this).recv = Date.now() })
      this.addEventListener('error', (e) => log(`client socket error ${e.message ?? e.error?.message ?? ''}`))
      this.addEventListener('close', (e) => log(`client socket closed code=${e.code} reason=${JSON.stringify(e.reason)} clean=${e.wasClean} ${ages(this)}`))
    }
    send(d) {
      stamp(this).send = Date.now()
      return super.send(d)
    }
    close(code, reason) {
      log(`client calls close code=${code} reason=${JSON.stringify(reason)} ${ages(this)} from ${caller()}`)
      return super.close(code, reason)
    }
  }
}

try {
  const WS = createRequire(join(process.cwd(), 'closelog.cjs'))('ws')
  const { emit, close, send, terminate } = WS.prototype
  WS.prototype.emit = function (ev, ...a) {
    if (ev === 'message') stamp(this).recv = Date.now()
    else if (ev === 'ping' || ev === 'pong') stamp(this)[ev] = Date.now()
    else if (ev === 'error') log(`ws socket error ${a[0]?.message ?? a[0]}`)
    else if (ev === 'close') log(`ws socket closed code=${a[0]} reason=${JSON.stringify(String(a[1] ?? ''))} ${ages(this)}`)
    return emit.call(this, ev, ...a)
  }
  WS.prototype.send = function (...a) {
    stamp(this).send = Date.now()
    return send.apply(this, a)
  }
  WS.prototype.close = function (code, reason) {
    log(`ws calls close code=${code} reason=${JSON.stringify(String(reason ?? ''))} ${ages(this)} from ${caller()}`)
    return close.call(this, code, reason)
  }
  WS.prototype.terminate = function () {
    log(`ws calls terminate ${ages(this)} from ${caller()}`)
    return terminate.call(this)
  }
} catch {
  // a process that cannot resolve ws has no ws sockets to watch
}
