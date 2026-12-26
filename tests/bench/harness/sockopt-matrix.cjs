// lab/dynmysql: one socket option case per run (argv[2]), for strace; the socket reaches the caller untyped, as ioredis' does.
const net = require('net')
const tls = require('tls')

const which = process.argv[2]
const [transport, form] = which.split('-')

function asCallback(promise, callback) {
  promise.then((value) => callback(null, value), (error) => callback(error))
}

function open(port) {
  return new Promise((resolve) => {
    process.nextTick(() => {
      const options = { port, host: '127.0.0.1', rejectUnauthorized: false }
      if (form === 'optnodelay') options.noDelay = true
      if (form === 'optkeepalive') options.keepAlive = true
      resolve(transport === 'tls' ? tls.connect(options) : net.createConnection(options))
    })
  })
}

const server = net.createServer((peer) => {
  peer.on('error', () => {})
})
server.listen(0, '127.0.0.1', () => {
  asCallback(open(server.address().port), (error, stream) => {
    stream.on('error', () => {})
    if (form === 'nodelay') stream.setNoDelay(true)
    if (form === 'keepalive') stream.setKeepAlive(true, 5000)
    if (form === 'latenodelay') stream.once('connect', () => stream.setNoDelay(true))
    if (form === 'latekeepalive') stream.once('connect', () => stream.setKeepAlive(true, 5000))
    if (form === 'idle') {
      stream.setTimeout(20)
      stream.once('timeout', () => console.log(which, 'timeout fired'))
      stream.unref()
      stream.ref()
    }
    setTimeout(() => {
      console.log(which, 'done')
      stream.destroy()
      server.close()
      process.exit(0)
    }, 200)
  })
})
