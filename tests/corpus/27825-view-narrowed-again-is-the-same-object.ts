// A record held as a view (built by spreading another view) and returned as a narrower interface is the SAME object: writes through either
// name are seen through the other, and the narrower name hides no member from Object.keys, spread, JSON or `in`.
interface Snapshot {
  userJid: string;
  altUserJid?: string;
  deviceJids: string[];
  updatedAtMs: number;
}
interface Stored extends Snapshot {
  expiresAtMs: number;
}

class Store {
  private readonly records = new Map<string, Stored>();
  upsert(snapshots: Snapshot[], ttl: number): void {
    for (const snapshot of snapshots) {
      this.records.set(snapshot.userJid, { ...snapshot, expiresAtMs: snapshot.updatedAtMs + ttl });
    }
  }
  stored(userJid: string): Stored | undefined {
    return this.records.get(userJid);
  }
  readLive(userJid: string, now: number): Snapshot | null {
    const record = this.records.get(userJid);
    if (!record) return null;
    if (record.expiresAtMs <= now) return null;
    return record;
  }
}

const raw: any = JSON.parse('{"userJid":"a","deviceJids":["a:0","a:1"],"updatedAtMs":5,"extra":true}');
const parsed: Snapshot = raw;
const store = new Store();
store.upsert([parsed, { userJid: "b", altUserJid: "c", deviceJids: [], updatedAtMs: 7 }], 100);

for (const id of ["a", "b", "z"]) {
  const narrow = store.readLive(id, 10);
  if (narrow === null) {
    console.log("none", id);
    continue;
  }
  const wide = store.stored(id)!;
  console.log(narrow.userJid, narrow.altUserJid, narrow.deviceJids.join(","), narrow.updatedAtMs);
  console.log(Object.keys(narrow).join(","), "expiresAtMs" in narrow, JSON.stringify(narrow));
  console.log(JSON.stringify({ ...narrow }));
  wide.updatedAtMs += 1;
  narrow.userJid = narrow.userJid + "!";
  narrow.deviceJids.push("pushed");
  console.log(narrow.updatedAtMs, wide.userJid, wide.deviceJids.join(","));
  const again = store.readLive(id, 10)!;
  console.log(again.userJid, again.deviceJids.length, again === narrow);
  again.altUserJid = "set";
  console.log(wide.altUserJid, narrow.altUserJid, JSON.stringify(wide));
}
console.log(store.readLive("a", 1000));
