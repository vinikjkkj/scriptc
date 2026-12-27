// A socket whose write buffer (and paused receive buffer) grew past the retained size drains, gives the storage back, and keeps
// working: more backlogs, small writes and unshift on the same socket arrive whole and in order.
import { createServer, connect } from 'net'
const big = (tag: string, n: number) => Buffer.alloc(n, tag)
const sum = (b: Buffer) => {
  let s = 0
  for (let i = 0; i < b.length; i += 1009) s = (s * 31 + b[i]) % 1000003
  return s
}
let state = 'start'
const watchdog = setTimeout(() => {
  console.log('stuck:', state)
  process.exit(0)
}, 30000)
const sizes = [3 * 1024 * 1024, 10, 1024 * 1024, 70000, 5, 2 * 1024 * 1024]
const total = sizes.reduce((a, b) => a + b, 0)
const srv = createServer((c) => {
  const got: Buffer[] = []
  let have = 0
  let round = 0
  let done = false
  let want = sizes[0]
  let held: Buffer[] | null = []
  const step = (chunk: Buffer) => {
    state = 'server have ' + have + ' round ' + round + ' got ' + chunk.length
    if (held !== null) {
      // hold the first chunks back, then put them all in front again as one large block
      held.push(chunk)
      const all = Buffer.concat(held)
      if (all.length >= 200000) {
        held = null
        c.pause()
        c.unshift(all)
        setImmediate(() => c.resume())
      }
    } else {
      got.push(chunk)
      have += chunk.length
      while (round < sizes.length && have >= want) {
        console.log('round', round, 'arrived', want)
        round++
        if (round < sizes.length) want += sizes[round]
        c.write('k')
      }
    }
    if (have === total && !done) {
      done = true
      console.log('total', have, 'sum', sum(Buffer.concat(got)))
      c.end()
    }
  }
  c.on('data', step)
})
srv.listen(0, '127.0.0.1', () => {
  const c = connect((srv.address() as { port: number }).port, '127.0.0.1')
  let i = 0
  const next = () => {
    if (i < sizes.length) {
      c.write(big(String.fromCharCode(97 + i), sizes[i]))
      i++
    }
  }
  c.on('connect', next)
  c.on('data', (d: Buffer) => {
    for (let k = 0; k < d.length; k++) next()
  })
  c.on('end', () => {
    console.log('client saw end')
    c.end()
  })
  c.on('close', () => srv.close(() => {
    clearTimeout(watchdog)
    console.log('closed')
  }))
})
