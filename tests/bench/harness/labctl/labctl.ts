// LAB control: the real ioredis decoder and Buffer pieces, output compared with node and between arms.
import { Redis } from 'ioredis'

async function main(): Promise<void> {
    const r = new Redis()
    const out: string[] = []
    await r.del('lab:l', 'lab:s', 'lab:n')
    for (const n of [0, 1, 5, 9, 10, 99, 100, 1000, 1023, 1024, 5000, 70000, 300000]) {
        await r.set('lab:s', 'x'.repeat(n))
        const v = await r.get('lab:s')
        out.push(`${n}:${String(v).length}:${v === 'x'.repeat(n)}`)
    }
    for (let i = 0; i < 3000; i++) await r.rpush('lab:l', 'e' + i)
    const all = await r.lrange('lab:l', 0, -1)
    out.push(`${all.length}:${all[0]}:${all[2999]}:${all.join('').length}`)
    out.push(String(await r.llen('lab:l')), String(await r.incrby('lab:n', 123456789)))
    const b: any = await r.getBuffer('lab:s')
    out.push(`${b instanceof Buffer}:${b.length}:${b.subarray(1, 4).toString()}:${b.subarray(-3).toString()}`)
    await r.quit()
    console.log(out.join('\n'))
}
main()
