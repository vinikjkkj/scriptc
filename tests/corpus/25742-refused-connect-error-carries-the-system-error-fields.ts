// The refused-connect error is a system error: name Error, message 'connect ECONNREFUSED 127.0.0.1:<port>', code,
// a negative errno, syscall 'connect', address and port; the errno is the libuv one (-111 on Linux, -4078 on Windows).
import * as net from 'net'

// A privileged port nothing serves. One taken with listen(0) and closed again is handed to the next listener, and
// a program running beside this one then answers where the refusal was expected.
const port = 1
const s = net.connect(port, '127.0.0.1')
s.on('error', (e: NodeJS.ErrnoException & { address?: string; port?: number }) => {
  console.log(e instanceof Error, e.name, e.message === `connect ECONNREFUSED 127.0.0.1:${port}`)
  console.log(e.code, typeof e.errno, e.errno !== undefined && e.errno < 0, e.syscall, e.address, e.port === port)
  console.log(Object.keys(e).sort().join(','))
})
