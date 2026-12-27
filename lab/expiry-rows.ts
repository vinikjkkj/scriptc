// The three memory caches: a stored record handed out under the snapshot type keeps every member.
interface Snap { readonly jid: string; readonly alt?: string; readonly devices: readonly string[]; readonly updatedAtMs: number }
interface Rec extends Snap { readonly expiresAtMs: number }
interface Store {
    put(s: Snap): Promise<void>
    getBatch(jids: readonly string[]): Promise<readonly (Snap | null)[]>
    get(jid: string): Promise<Snap | null>
}
class Memory implements Store {
    private readonly records: Map<string, Rec> = new Map()
    async put(s: Snap): Promise<void> {
        this.records.set(s.jid, { ...s, expiresAtMs: s.updatedAtMs + 10 })
    }
    async getBatch(jids: readonly string[]): Promise<readonly (Snap | null)[]> {
        const out = new Array<Snap | null>(jids.length)
        for (let i = 0; i < jids.length; i += 1) out[i] = this.live(jids[i])
        return out
    }
    async get(jid: string): Promise<Snap | null> {
        const record = this.records.get(jid)
        if (!record) return null
        if (record.expiresAtMs <= 0) return null
        return record
    }
    private live(jid: string): Snap | null {
        const record = this.records.get(jid)
        if (!record) return null
        return record
    }
}
function locked(store: Store): Store {
    return {
        put: (s) => store.put(s),
        getBatch: (jids) => store.getBatch(jids),
        get: (jid) => store.get(jid),
    }
}
async function main(): Promise<void> {
    const store = locked(new Memory())
    await store.put({ jid: 'a', devices: ['d'], updatedAtMs: 5 })
    const batch = await store.getBatch(['a', 'b'])
    console.log(JSON.stringify(batch))
    console.log(batch)
    const one = await store.get('a')
    console.log(JSON.stringify(one))
    console.log(one)
}
void main()
