// A record returned as a narrower type is the stored record: identity, writes through either name, and the members that
// JSON and Object.keys list.
interface Snapshot {
  userJid: string;
  participants: readonly string[];
  updatedAtMs: number;
}

interface Stored extends Snapshot {
  expiresAtMs: number;
}

const records = new Map<string, Stored>();

function upsert(snapshot: Snapshot): void {
  records.set(snapshot.userJid, { ...snapshot, expiresAtMs: snapshot.updatedAtMs + 100 });
}

async function get(jid: string): Promise<Snapshot | null> {
  const record = records.get(jid);
  if (!record) return null;
  return record;
}

async function main(): Promise<void> {
  upsert({ userJid: "g", participants: ["a", "b"], updatedAtMs: 1 });
  const one = await get("g");
  const two = await get("g");
  if (!one || !two) return;
  const stored = records.get("g");
  if (!stored) return;
  const narrow: Snapshot = stored;
  console.log("identity", one === two, one === narrow);
  stored.updatedAtMs = 2;
  console.log("later write to stored", one.updatedAtMs, two.updatedAtMs);
  one.userJid = "h";
  console.log("write to returned", stored.userJid, two.userJid);
  console.log("json", JSON.stringify(one), Object.keys(one).join(","));
}

void main();
