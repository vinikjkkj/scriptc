// A record returned as a narrower type whose shape also crosses into a dynamic slot: the write made through the
// dynamic side reaches the stored record, and identity, JSON and keys stay those of the one object.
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

function poke(value: unknown): void {
  const open = value as Record<string, unknown>;
  open["updatedAtMs"] = 7;
  console.log("dynamic json", JSON.stringify(value), Object.keys(open).join(","));
}

async function main(): Promise<void> {
  upsert({ userJid: "g", participants: ["a", "b"], updatedAtMs: 1 });
  const one = await get("g");
  const stored = records.get("g");
  if (!one || !stored) return;
  poke(one);
  console.log("write through the narrow one", stored.updatedAtMs, one.updatedAtMs);
  stored.updatedAtMs = 9;
  console.log("write to stored", one.updatedAtMs);
  one.userJid = "h";
  console.log("write to returned", stored.userJid);
  const two = await get("g");
  if (!two) return;
  console.log("identity", one === two);
  poke(two);
  console.log("after", stored.updatedAtMs, one.updatedAtMs, two.participants.join("+"), stored.participants.length);
  console.log("json", JSON.stringify(one), Object.keys(one).join(","));
}

void main();
