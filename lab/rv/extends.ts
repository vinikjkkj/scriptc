interface Snapshot {
  userJid: string;
  altUserJid?: string;
  deviceJids: string[];
  seen: Map<string, number>;
  meta: { hits: number };
  updatedAtMs: number;
}

interface Stored extends Snapshot { expiresAtMs: number }

interface Contract {
  find(jid: string, nowMs: number): Promise<Snapshot | null>;
}

class MemoryStore implements Contract {
  private readonly records = new Map<string, Stored>();

  put(snapshot: Snapshot, expiresAtMs: number): void {
    this.records.set(snapshot.userJid, { ...snapshot, expiresAtMs });
  }

  async find(jid: string, nowMs: number): Promise<Snapshot | null> {
    return this.read(jid, nowMs);
  }

  stored(jid: string): number[] {
    const r = this.records.get(jid);
    if (!r) return [];
    return [r.deviceJids.length, r.seen.size, r.meta.hits, r.updatedAtMs];
  }

  private read(jid: string, nowMs: number): Snapshot | null {
    const record = this.records.get(jid);
    if (!record) return null;
    if (record.expiresAtMs <= nowMs) {
      this.records.delete(jid);
      return null;
    }
    return record;
  }
}

async function main(): Promise<void> {
  const impl = new MemoryStore();
  impl.put(
    { userJid: "u", deviceJids: ["d0"], seen: new Map<string, number>(), meta: { hits: 0 }, updatedAtMs: 1 },
    100,
  );
  const store: Contract = impl;
  const a = await store.find("u", 0);
  const b = await store.find("u", 0);
  if (!a || !b) return;
  console.log("same", a === b);
  a.meta.hits = 7;
  console.log("nested object", b.meta.hits, impl.stored("u")[2]);
  a.deviceJids.push("d1");
  console.log("array push", b.deviceJids.length, impl.stored("u")[0]);
  a.deviceJids[0] = "changed";
  console.log("array store", b.deviceJids[0]);
  a.seen.set("x", 1);
  console.log("map", b.seen.size, impl.stored("u")[1]);
  a.updatedAtMs = 42;
  console.log("field", b.updatedAtMs, impl.stored("u")[3]);
  const c = await store.find("u", 0);
  if (!c) return;
  console.log("third read", c.updatedAtMs, c.meta.hits, c.deviceJids.join(","), c.seen.size);
  console.log("keys", Object.keys(c).join(","));
}

main();
