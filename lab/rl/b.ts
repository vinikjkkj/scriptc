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

function seed(jid: string): void {
  records.set(jid, { expiresAtMs: 6, userJid: jid, deviceJids: ["seeded"] });
}

function read(jid: string): Snapshot | null {
  return records.get(jid) ?? null;
}

put({ userJid: "a", deviceJids: ["d"] });
seed("b");
console.log(JSON.stringify(read("a")), JSON.stringify(read("b")));
console.log(JSON.stringify(JSON.parse('{"userJid":"c","deviceJids":[]}') as Snapshot));
