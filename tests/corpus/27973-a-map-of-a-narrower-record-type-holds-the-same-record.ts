// A record put in a map of a narrower type is the stored record:
// identity, writes in both directions, JSON and keys.
interface Snapshot {
  userJid: string;
  participants: readonly string[];
  updatedAtMs: number;
}

interface Stored extends Snapshot {
  expiresAtMs: number;
}

const stored: Stored = { userJid: "g", participants: ["a", "b"], updatedAtMs: 1, expiresAtMs: 101 };


function check(one: Snapshot, two: Snapshot): void {
  const narrow: Snapshot = stored;
  console.log("identity", one === two, one === narrow);
  stored.updatedAtMs = 2;
  console.log("write to stored", one.updatedAtMs, two.updatedAtMs);
  one.userJid = "h";
  console.log("write to returned", stored.userJid, two.userJid);
  console.log("json", JSON.stringify(one));
  console.log("keys", Object.keys(one).join(","));
}

const index = new Map<string, Snapshot>();
index.set("g", stored);
const one = index.get("g");
const two = index.get("g");
if (one && two) check(one, two);
