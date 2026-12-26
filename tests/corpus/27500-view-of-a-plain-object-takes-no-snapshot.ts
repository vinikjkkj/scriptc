// Rows of an untyped result read through a record type: the view answers from the object.
type Row = Record<string, unknown>;
interface Named extends Record<string, unknown> {
  id: number;
  name: string;
}

function load(text: string): any {
  return JSON.parse(text);
}

const text = '[{"b":1,"a":"x","10":"ten","2":"two","c":null,"blob":{"n":1}},{"b":2,"a":"y"}]';
const source: any = load(text);
const rows = source as Row[];
const row = rows[0]!;

console.log(String(row.a), Number(row.b), Object.keys(row).join(","));
source[0].a = "changed";
source[0].added = 5;
delete source[0].b;
console.log(String(row.a), String(row.b), String(row.added), Object.keys(row).join(","));
console.log("a" in row, "b" in row, "added" in row, "zz" in row);
row.viaView = "v";
row.a = "again";
delete row.c;
console.log(String(source[0].viaView), String(source[0].a), "c" in source[0], Object.keys(source[0]).join(","));
console.log(JSON.stringify(row));
console.log(JSON.stringify({ ...row }));
let seen = "";
for (const k in row) seen += k + ";";
console.log(seen);
console.log(JSON.stringify(Object.entries(row)));
console.log(row, rows.length, rows[0] === row);

// Held after its source is gone.
function first(): Row {
  const local: any = load('[{"k":"held","9":1,"z":2}]');
  return (local as Row[])[0]!;
}
const held = first();
console.log(String(held.k), Object.keys(held).join(","), JSON.stringify(held), JSON.stringify({ ...held }));

// A second cast of the same object and a rest copy.
const again = (source as Row[])[1]!;
const a = again.a;
console.log(String(a), JSON.stringify(Object.assign({}, again)));

// Declared members beside the index signature.
const named = (load('[{"extra":"e","id":7,"7":"seven","name":"n","more":true}]') as Named[])[0]!;
console.log(named.id, named.name, String(named.extra), Object.keys(named).join(","), JSON.stringify(named), JSON.stringify({ ...named }));

const m = new Map<string, Row>();
for (const r of rows) m.set(String(r.a), r);
console.log(m.size, JSON.stringify([...m.values()]));

// Readers that take the record itself: widening, computed keys, clones.
function keysOf(r: Record<string, unknown>): string {
  return Object.keys(r).join(",");
}
const fresh = (load('[{"id":1,"name":"q","k1":"v1","k2":2}]') as Named[])[0]!;
const widened: Row = fresh;
console.log(keysOf(fresh), keysOf(widened), String(widened["k" + 1]), "k2" in widened);
const fresh3 = (load('[{"id":3,"name":"c","x":"y"}]') as Named[])[0]!;
console.log(JSON.stringify(structuredClone(fresh3)), JSON.stringify([fresh3]), JSON.stringify({ inner: fresh3 }));
const back: any = fresh3;
console.log(back.x, back === back, Object.keys(back).join(","));
const spread2: Record<string, unknown> = { ...widened };
console.log(JSON.stringify(spread2));
const { id, name } = fresh3;
console.log(id, name, Object.entries(fresh3).length);
