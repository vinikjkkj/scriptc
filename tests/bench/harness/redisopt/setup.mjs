// lab/dynmysql: requirepass plus an ACL user on the job's redis service.
import { Redis } from 'ioredis'
const r = new Redis(6379, '127.0.0.1')
await r.call('ACL', 'SETUSER', 'bob', 'on', '>bobpw', '~*', '&*', '+@all')
await r.config('SET', 'requirepass', 'pw')
r.disconnect()
