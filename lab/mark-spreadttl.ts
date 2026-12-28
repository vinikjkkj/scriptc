// lab: the shape of WaPreKeyRedisStore.markKeyAsUploaded, spreadttl
import { readFileSync } from "node:fs"
function rssKB(): string {
    const line = readFileSync("/proc/self/status", "utf8").split("\n").find((l) => l.startsWith("VmRSS:"))
    return line === undefined ? "?" : line.slice(6).trim()
}
class Pipe {
    n = 0
    hset(key: string, field: string, value: string): void {
        this.n += key.length + field.length + value.length
    }
    pexpire(key: string, ms: number): void {
        this.n += key.length + ms
    }
    async exec(): Promise<void> {
        await new Promise<void>((resolve) => setTimeout(resolve, 1))
    }
}
class Store {
    ttl: number | undefined = 1000
    total = 0
    k(a: string, b: string): string {
        return "zapo:" + a + ":" + b
    }
    touch(pipeline: Pipe, keys: readonly string[]): void {
        this.total += keys.length
        if (this.ttl === undefined) return
        for (const key of keys) pipeline.pexpire(key, this.ttl)
    }
    async smembers(): Promise<string[]> {
        const out: string[] = []
        for (let i = 0; i < 5000; i += 1) out.push(String(i))
        return out
    }
    async mark(keyId: number): Promise<void> {
        const availKey = this.k("avail", "s")
        const allIds = await this.smembers()
        const pipeline = new Pipe()
        const touchedKeys: string[] = []
        for (const idStr of allIds) {
            const id = Number(idStr)
            if (id <= keyId) {
                const pkKey = this.k("pk", idStr)
                pipeline.hset(pkKey, "uploaded", "1")
                touchedKeys.push(pkKey)
            }
        }
        if (touchedKeys.length > 0) {
            this.touch(pipeline, [...touchedKeys, availKey])
        }
        await pipeline.exec()
    }
}
async function main(): Promise<void> {
    const store = new Store()
    for (let i = 1; i <= 120; i += 1) {
        await store.mark(4000)
        if (i === 20 || i === 70 || i === 120) console.log("spreadttl call=" + i + " total=" + store.total + " rssKB=" + rssKB())
    }
}
void main()
