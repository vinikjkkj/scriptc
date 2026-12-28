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
  const seen: string[] = [];
  for (const key in record) seen.push(key);
  console.log(label, seen.join(","), record.expiresAtMs, "ephemeral" in record);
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

// A source that already owns the added member keeps its place and takes the new value.
const owning = { groupJid: "g", expiresAtMs: 1, participants: ["f"], updatedAtMs: 6 };
upsert(owning);
show("owns it");
const stored = records.get("g");
if (stored) {
  upsert(stored);
  show("its own record");
  const again: Snapshot = stored;
  upsert(again);
  show("its own record, narrowed");
}
upsert({ groupJid: "g", participants: ["h"], ephemeral: undefined, updatedAtMs: 7 });
show("own undefined");
const parsedOwning = JSON.parse('{"expiresAtMs":2,"groupJid":"g","participants":["i"],"updatedAtMs":8}') as Snapshot;
upsert(parsedOwning);
show("parsed, owns it");
upsert({ groupJid: "g", participants: ["j"], updatedAtMs: 9 });
show("record again");
