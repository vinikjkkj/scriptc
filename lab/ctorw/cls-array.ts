interface Row { a?: string | null; b?: number; c?: string; d?: number; e?: string }
const plain: Row = { a: "p" };
plain.c = "late";
plain.b = 2;
console.log("plain", Object.keys(plain).join("|"), JSON.stringify(plain));
class Box { a: string | null = "x"; b = 1; d = 4 }
function open(): { held: any; view: Row } { const held: any = new Box(); const view: Row = held; return { held, view }; }
function show(tag: string, held: any, view: Row): void { console.log(tag, view.a, view.b, view.c, view.d, view.e, "|", held.a, held.b, held.c, held.d, held.e); }
const w = open();
const helds: any[] = [open().held, open().held];
const list: Row[] = helds as Row[];
for (const r of list) { r.a = "arr"; r.c = "ac"; }
console.log(list.map((r) => r.a + "/" + String(r.c)).join(","), helds[0].c, helds[1].a);
console.log(JSON.stringify(list));
