// A TCP connect to a port nobody listens on: 'error' (ECONNREFUSED) first, then 'close' with hadError true;
// no 'connect' event, and the socket ends destroyed.
import * as net from 'net'

// A privileged port nothing serves. One taken with listen(0) and closed again is handed to the next listener, and
// a program running beside this one then answers where the refusal was expected.
const port = 1
const s = net.connect(port, '127.0.0.1')
const order: string[] = []
s.on('connect', () => order.push('connect'))
s.on('error', (e: NodeJS.ErrnoException) => order.push('error:' + e.code))
s.on('close', (hadError: boolean) => {
  order.push('close:' + hadError)
  console.log(order.join(' '), s.destroyed)
})
