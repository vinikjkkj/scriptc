// A record returned under a narrower interface is the SAME object: a later write through the wide name is seen, and every member stays.
interface Snap { readonly userJid: string; readonly altUserJid?: string; readonly deviceJids: readonly string[]; readonly updatedAtMs: number }
interface Rec extends Snap { readonly expiresAtMs: number }
class Store {
    private readonly records: Map<string, Rec> = new Map()
    upsert(snapshots: readonly Snap[]): void {
        for (let i = 0; i < snapshots.length; i += 1) {
            const s = snapshots[i]
            this.records.set(s.userJid, { ...s, expiresAtMs: s.updatedAtMs + 10 })
        }
    }
    raw(j: string): Rec | undefined { return this.records.get(j) }
    readLive(j: string): Snap | null {
        const record = this.records.get(j)
        if (!record) return null
        return record
    }
}
const st = new Store()
st.upsert([{ userJid: 'a', deviceJids: ['d1'], updatedAtMs: 1 }])
const a = st.readLive('a')
const b = st.readLive('a')
const r = st.raw('a')
if (r !== undefined && a !== null) {
    ;(r as { updatedAtMs: number }).updatedAtMs = 99
    console.log(a.updatedAtMs)
    console.log(JSON.stringify(a))
    console.log(Object.keys(a).join(), 'expiresAtMs' in a)
}
