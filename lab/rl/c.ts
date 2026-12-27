interface Snapshot {
  readonly userJid: string;
  readonly deviceJids: string[];
}

interface Stored extends Snapshot {
  readonly expiresAtMs: number;
}

const records = new Map<string, Stored>();

function put(snapshot: Snapshot): void {
  records.set(snapshot.userJid, { ...snapshot, expiresAtMs: 5 });
}

function read(jid: string): Snapshot | null {
  return records.get(jid) ?? null;
}

put({ userJid: "a", deviceJids: ["d"] });
console.log(JSON.stringify(read("a")));
const loaded = JSON.parse('{"expiresAtMs":1,"deviceJids":[],"userJid":"c"}') as Stored;
records.set(loaded.userJid, loaded);
console.log(JSON.stringify(read("c")), Object.keys(loaded).join(","));
console.log(JSON.stringify(JSON.parse('{"userJid":"d","deviceJids":[]}') as Snapshot));
