// An array returned as an array of a narrower record type holds the stored records:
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

function list(all: Stored[]): readonly Snapshot[] {
  return all;
}

const all: Stored[] = [stored];
const one = list(all)[0];
const two = list(all)[0];
if (one && two) check(one, two);
