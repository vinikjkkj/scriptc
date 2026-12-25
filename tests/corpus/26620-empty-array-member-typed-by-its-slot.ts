// `const created = { ..., companions: [] }` kept, persisted and returned: one object, its empty list typed by where it goes.
interface Companion {
  jid: string;
  key: number;
}
interface Epoch {
  rawId: number;
  index: number;
  companions: Companion[];
  pending?: string;
}
class Host {
  private epoch: Epoch | null = null;
  async persist(e: Epoch): Promise<void> {
    await null;
    console.log("persist", e.rawId, e.companions.length, e === this.epoch);
  }
  async create(): Promise<Epoch> {
    const created = { rawId: 7, index: 0, companions: [] };
    if (this.epoch) {
      return this.epoch;
    }
    this.epoch = created;
    await this.persist(created);
    return created;
  }
  current(): Epoch | null {
    return this.epoch;
  }
}
async function main(): Promise<void> {
  const host = new Host();
  const a = await host.create();
  a.companions.push({ jid: "x", key: 1 });
  const held = host.current();
  console.log(held === a, held?.companions.length, held?.companions[0]?.jid, a.pending);
  console.log((await host.create()) === a);
}
void main();
