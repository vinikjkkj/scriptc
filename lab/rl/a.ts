interface Snapshot {
  readonly userJid: string;
  readonly altUserJid?: string;
  readonly deviceJids: string[];
  readonly updatedAtMs: number;
}

interface Stored extends Snapshot {
  readonly expiresAtMs: number;
}

class Store {
  private readonly records = new Map<string, Stored>();

  put(snapshot: Snapshot, ttl: number): void {
    this.records.set(snapshot.userJid, { ...snapshot, expiresAtMs: snapshot.updatedAtMs + ttl });
  }

  stored(jid: string): Stored | undefined {
    return this.records.get(jid);
  }

  read(jid: string, nowMs: number): Snapshot | null {
    const record = this.records.get(jid);
    if (!record) return null;
    if (record.expiresAtMs <= nowMs) return null;
    return record;
  }
}

function show(label: string, r: Snapshot | null | undefined): void {
  if (!r) {
    console.log(label, "none");
    return;
  }
  console.log(label, JSON.stringify(r), Object.keys(r).join(","), "altUserJid" in r, r.altUserJid);
  const names: string[] = [];
  for (const k in r) names.push(k);
  console.log(label, names.join(","), Object.entries(r).length);
}

const store = new Store();
const plain: Snapshot = { userJid: "plain", deviceJids: ["d0"], updatedAtMs: 1 };
const undef: Snapshot = { userJid: "undef", altUserJid: undefined, deviceJids: [], updatedAtMs: 2 };
const full: Snapshot = { userJid: "full", altUserJid: "lid", deviceJids: ["d1", "d2"], updatedAtMs: 3 };
const parsed = JSON.parse('{"zzz":9,"updatedAtMs":4,"userJid":"parsed","deviceJids":["p"],"expiresAtMs":0}') as Snapshot;
for (const s of [plain, undef, full, parsed]) {
  store.put(s, 100);
  show("stored " + s.userJid, store.stored(s.userJid));
  show("read " + s.userJid, store.read(s.userJid, 0));
  const a = store.read(s.userJid, 0);
  const b = store.read(s.userJid, 0);
  if (a && b) {
    console.log("same", a === b, a === s, a.deviceJids === s.deviceJids);
    s.deviceJids.push("pushed");
    console.log("shared", a.deviceJids.join(","), b.deviceJids.length);
    a.deviceJids.push("again");
    console.log("shared back", s.deviceJids.join(","));
  }
}
show("source", plain);
show("source", parsed);
