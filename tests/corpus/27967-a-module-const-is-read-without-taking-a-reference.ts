// Reading a module const may skip the reference count: the binding cannot change. What it holds can, and a module let can.

const NAMES = ["alpha", "beta", "gamma"];
const TEXT = "s.whatsapp.net";
const TABLE = new Map<string, string>([["a", "first"], ["b", "second"]]);
const BOX = { label: "old", list: ["x"] };
let current = ["one", "two", "three"];

function count(): number {
  let total = 0;
  for (let index = 0; index < NAMES.length; index += 1) total += NAMES[index]!.length;
  return total;
}

function match(value: string, from: number): string {
  const length = value.length - from;
  for (let index = 0; index < NAMES.length; index += 1) {
    const name = NAMES[index]!;
    if (name.length === length && value.startsWith(name, from)) return name;
  }
  return value.slice(from);
}

function emptied(): number {
  NAMES.length = 0;
  NAMES.push("delta", "epsilon");
  return 0;
}

function replaced(): number {
  current = ["uno", "dos"];
  return 1;
}

function fail(): number {
  throw new Error("no index");
}

function cleared(): string {
  TABLE.clear();
  TABLE.set("a", "again");
  return "a";
}

function relabel(): number {
  BOX.label = "new" + BOX.label.length;
  BOX.list = ["y", "z"];
  return 0;
}

function nested(depth: number): string {
  if (depth === 0) return TEXT;
  return NAMES[0]! + "/" + nested(depth - 1) + "/" + TEXT.slice(0, depth);
}

for (let round = 0; round < 3; round++) console.log(count(), match("x@beta", 2), match("x@nope", 2));
console.log(TEXT.startsWith("s."), TEXT.length, TEXT.charCodeAt(2), TEXT.indexOf("app"));
console.log(nested(3));
console.log(NAMES[emptied()], NAMES.length, NAMES.join("+"));
console.log(current[replaced()], current.join("+"));
current = ["one", "two", "three"];
console.log(current.indexOf(["two", "uno"][replaced()]!), current.join("+"));
try {
  console.log(NAMES[fail()]);
} catch (error) {
  console.log((error as Error).message, NAMES.length);
}
try {
  console.log(TEXT.charCodeAt(fail()));
} catch (error) {
  console.log((error as Error).message, TEXT);
}
console.log(TABLE.get("a"), TABLE.get(cleared()), TABLE.size);
console.log(BOX.label, BOX.list[relabel()], BOX.label, BOX.list.length);
const ordered = [3, 1, 2];
ordered.sort((left, right) => NAMES[0]!.length * (left - right) + (count() - count()));
console.log(ordered.join(","), match("y@epsilon", 2), count());
