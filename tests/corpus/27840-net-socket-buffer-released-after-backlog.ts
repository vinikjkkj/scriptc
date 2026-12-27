// A socket whose write buffer and receive buffer grew past the retained size drains, gives the storage back, and keeps working:
// the buffers grow again, more data arrives, and everything comes out whole and in order.
import { createServer, connect } from 'net'
const big = (tag: string, n: number) => Buffer.alloc(n, tag)
const sum = (b: Buffer) => {
  let s = 0
  for (let i = 0; i < b.length; i += 1009) s = (s * 31 + b[i]) % 1000003
  return s
}
// the 8 MB writes cannot be taken by the kernel at once: the rest waits in the socket's write buffer
const sizes = [8 * 1024 * 1024, 10, 1024 * 1024, 70000, 5, 8 * 1024 * 1024]
const total = sizes.reduce((a, b) => a + b, 0)
const srv = createServer((c) => {
  const got: Buffer[] = []
  let have = 0
  let round = 0
  let done = false
  let want = sizes[0]
  let holding = true
  let held: Buffer[] = []
  const step = (chunk: Buffer) => {
    if (holding) {
      // hold the first chunks back, then put them all in front again as one large block
      held.push(chunk)
      const all = Buffer.concat(held)
      if (all.length >= 200000) {
        holding = false
        held = []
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
        // the same again on a socket whose buffers have already been given back once
        if (round === 2) holding = true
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
  c.on('close', () => srv.close(() => console.log('closed')))
})
