// lab/dynmysql: TLS (6390) and plain (6391) forwards to redis, one log line per accepted connection.
import fs from 'node:fs'
import net from 'node:net'
import tls from 'node:tls'

const [key, cert, log] = process.argv.slice(2)
const forward = (label) => (client) => {
  fs.appendFileSync(log, label + '\n')
  const up = net.connect(6379, '127.0.0.1')
  client.on('error', () => up.destroy())
  up.on('error', () => client.destroy())
  client.pipe(up).pipe(client)
}
tls.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, forward('via-tls')).listen(6390, '127.0.0.1')
net.createServer(forward('via-plain-proxy')).listen(6391, '127.0.0.1')
