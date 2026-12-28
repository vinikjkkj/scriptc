/* Set and Map calls read a plain local receiver and key where they live. Each case below would read freed memory, or the wrong value,
 * if a borrow outlived what keeps it alive. */
type Node = { name: string; hits: number };

const suffix = String(process.argv.length > 99 ? "x" : "y");

function replaceHolderOfKey(): string {
  const key: Node = { name: "key" + suffix, hits: 1 };
  const other: Node = { name: "other" + suffix, hits: 2 };
  const map = new Map<Node, Node[]>();
  map.set(key, [key, other]);
  map.set(key, [other]);
  map.set(other, [key]);
  map.set(other, []);
  return `${key.name} ${other.name} ${map.size} ${map.get(key)?.length}`;
}

function replaceValueThatNamesTheKey(): string {
  const map = new Map<string, { id: string }>();
  let out = "";
  for (let i = 0; i < 50; i += 1) {
    const id = "id-" + (i % 3) + suffix;
    map.set(id, { id });
    map.set(id, { id: id + "!" });
    out = `${id} ${map.get(id)?.id}`;
  }
  return `${out} ${map.size}`;
}

function deleteTheBorrowedKey(): string {
  const set = new Set<string>();
  const map = new Map<string, string>();
  const nodes = new Set<Node>();
  const out: string[] = [];
  for (let i = 0; i < 40; i += 1) {
    const key = "k" + i + suffix;
    const node: Node = { name: key, hits: i };
    set.add(key);
    set.add(key);
    map.set(key, key);
    nodes.add(node);
    const had = set.delete(key);
    const gone = map.delete(key);
    nodes.delete(node);
    if (i === 39) out.push(`${had} ${gone} ${set.has(key)} ${map.has(key)} ${key} ${node.name} ${nodes.has(node)}`);
  }
  return `${out.join()} ${set.size} ${map.size} ${nodes.size}`;
}

function argumentRewritesTheBinding(): string {
  let key = "first" + suffix;
  const map = new Map<string, string>();
  map.set(key, (key = "second" + suffix));
  const before = [...map.keys()].join();
  let table = new Map<string, number>();
  table.set("a" + suffix, 1);
  const old = table;
  const got = table.get((table = new Map<string, number>()).size === 0 ? "a" + suffix : "b");
  return `${before} ${map.get("first" + suffix)} ${key} ${got} ${old.size} ${table.size}`;
}

function valueDropsTheOnlyOtherReference(): string {
  let held: Node | null = { name: "held" + suffix, hits: 0 };
  const map = new Map<Node, number>();
  const node: Node = held;
  held = null;
  map.set(node, 1);
  map.set(node, (map.delete(node), 2));
  return `${map.size} ${map.get(node)} ${node.name} ${held}`;
}

async function parksBetweenKeyAndValue(): Promise<string> {
  const map = new Map<string, number>();
  let key = "p" + suffix;
  const late = async (): Promise<number> => {
    await new Promise<void>((r) => setTimeout(r, 1));
    return 7;
  };
  map.set(key, await late());
  key = "q" + suffix;
  map.set(key, await late());
  return [...map.keys()].join() + " " + map.get(key);
}

for (let i = 0; i < 3; i += 1) {
  console.log(replaceHolderOfKey());
  console.log(replaceValueThatNamesTheKey());
  console.log(deleteTheBorrowedKey());
  console.log(argumentRewritesTheBinding());
  console.log(valueDropsTheOnlyOtherReference());
}
parksBetweenKeyAndValue().then((s) => console.log(s));
