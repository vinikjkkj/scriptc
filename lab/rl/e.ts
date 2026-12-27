interface Snapshot {
  readonly userJid: string;
  readonly altUserJid?: string;
  readonly deviceJids: readonly string[];
  readonly updatedAtMs: number;
  readonly seen: Map<string, number>;
}

interface Stored extends Snapshot {
  readonly expiresAtMs: number;
}

interface Contract {
  find(jid: string, nowMs: number): Promise<Snapshot | null>;
}

class Store implements Contract {
  private readonly records = new Map<string, Stored>();

  put(snapshot: Snapshot, ttl: number): void {
    this.records.set(snapshot.userJid, { ...snapshot, expiresAtMs: snapshot.updatedAtMs + ttl });
  }

  stored(jid: string): string {
    const r = this.records.get(jid);
    return r ? [r.userJid, r.altUserJid, r.deviceJids.length, r.updatedAtMs, r.expiresAtMs].join("|") : "none";
  }

  async find(jid: string, nowMs: number): Promise<Snapshot | null> {
    const record = this.records.get(jid);
    if (!record) return null;
    if (record.expiresAtMs <= nowMs) return null;
    return record;
  }
}

async function main(): Promise<void> {
  const impl = new Store();
  const backend: Record<string, unknown> = { store: impl };
  const typed = backend["store"] as unknown as Contract;
  const store: Contract = typed;
  const plain: Snapshot = { userJid: "plain", deviceJids: ["d0"], updatedAtMs: 1, seen: new Map<string, number>([["k", 1]]) };
  const undef: Snapshot = { userJid: "undef", altUserJid: undefined, deviceJids: [], updatedAtMs: 2, seen: new Map<string, number>([["k", 1]]) };
  const full: Snapshot = { userJid: "full", altUserJid: "lid", deviceJids: ["d1", "d2"], updatedAtMs: 3, seen: new Map<string, number>([["k", 1]]) };
  for (const s of [plain, undef, full]) {
    impl.put(s, 100);
    console.log("stored", impl.stored(s.userJid));
    const a = await store.find(s.userJid, 0);
    const b = await store.find(s.userJid, 0);
    if (!a || !b) continue;
    console.log("read", a.userJid, a.altUserJid, a.deviceJids.join(","), a.updatedAtMs);
    console.log("same", a === b, a === s, a.deviceJids === s.deviceJids, b.deviceJids === a.deviceJids);
    const boxed: unknown = a;
    const back = boxed as Snapshot;
    console.log("map", a.seen.size, a.seen === s.seen);
    console.log("back", back === a, back.userJid, back.updatedAtMs);
  }
}

void main();
