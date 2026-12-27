// lab/dynmysql: preload for the Node lane: what Execute.toPacket is given, per bench phase: executes, parameters and bytes by JS kind.
const Module = require('node:module')
let count = {}
const add = (k, n = 1) => { count[k] = (count[k] ?? 0) + n }
const load = Module._load
Module._load = function (request, parent) {
  const e = load.apply(this, arguments)
  if (/(^|\/)execute(\.js)?$/.test(request) && parent?.filename?.includes('mysql2') && e?.prototype?.toPacket && !e.prototype.counted) {
    const real = e.prototype.toPacket
    e.prototype.counted = true
    e.prototype.toPacket = function () {
      const list = this.parameters ?? []
      add('executes')
      add(`per_execute_${list.length <= 4 ? '00-04' : list.length <= 8 ? '05-08' : list.length <= 16 ? '09-16' : list.length <= 64 ? '17-64' : list.length <= 256 ? '065-256' : '257+'}`)
      list.forEach((v, i) => {
        const hinted = this.parameterDefinitions?.[i] && [1, 2, 3, 8].includes(this.parameterDefinitions[i].columnType)
        const kind = v === null ? 'null' : Buffer.isBuffer(v) ? 'buffer' : v instanceof Uint8Array ? 'uint8array' : typeof v === 'number' ? (hinted && Number.isInteger(v) ? 'number_int_hinted' : 'number') : typeof v === 'object' ? (v instanceof Date ? 'date' : 'json') : typeof v === 'string' && hinted ? 'string_int_hinted' : typeof v
        add(`n_${kind}`)
        if (typeof v === 'string') add(`bytes_${kind}`, Buffer.byteLength(v))
        else if (ArrayBuffer.isView(v)) add(`bytes_${kind}`, v.byteLength)
      })
      return real.apply(this, arguments)
    }
  }
  return e
}
const write = process.stdout.write.bind(process.stdout)
process.stdout.write = (chunk, ...rest) => {
  const m = typeof chunk === 'string' && /^\[phase-(begin|end)\] (\S+)/.exec(chunk)
  if (m) {
    if (m[1] === 'end') write(`PARAMS ${m[2]} ${JSON.stringify(count)}\n`)
    count = {}
  }
  return write(chunk, ...rest)
}
