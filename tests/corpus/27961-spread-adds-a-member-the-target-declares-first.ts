// An interface that extends another enumerates its own members first, a spread that adds them puts them last.
interface Snapshot {
  groupJid: string;
  participants: readonly string[];
  ephemeral?: number;
  updatedAtMs: number;
}

interface Stored extends Snapshot {
  readonly expiresAtMs: number;
}

const records = new Map<string, Stored>();

function upsert(snapshot: Snapshot): void {
  records.set(snapshot.groupJid, { ...snapshot, expiresAtMs: snapshot.updatedAtMs + 100 });
}

function get(jid: string): Snapshot | null {
  return records.get(jid) ?? null;
}

function show(label: string): void {
  const record = records.get("g");
  const narrow = get("g");
  if (!record || !narrow) return;
  console.log(label, Object.keys(record).join(","));
  console.log(label, JSON.stringify(record));
  console.log(label, JSON.stringify(narrow), narrow.participants.length, narrow.ephemeral);
}

upsert({ groupJid: "g", participants: ["a", "b"], updatedAtMs: 1 });
show("absent optional");
upsert({ groupJid: "g", participants: ["a"], ephemeral: 7, updatedAtMs: 2 });
show("present optional");
upsert({ updatedAtMs: 3, participants: ["c"], groupJid: "g" });
show("literal in another order");
const wider = { groupJid: "g", participants: ["d"], updatedAtMs: 4, extra: "x" };
upsert(wider);
show("extra member");
const parsed = JSON.parse('{"updatedAtMs":5,"groupJid":"g","participants":["e"],"z":1}') as Snapshot;
upsert(parsed);
show("parsed");
