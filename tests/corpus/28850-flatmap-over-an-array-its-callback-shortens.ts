// flatMap takes the length once and skips an index that is no longer there (HasProperty), as forEach does.
const show = (label: string, v: unknown): void => console.log(label, JSON.stringify(v));

const a: number[] = [1, 2, 3, 4];
let calls = 0;
show("set length", a.flatMap((x, i) => { calls++; if (i === 0) a.length = 2; return [x, i]; }));
show("after", [a.length, calls]);

const b: string[] = ["a", "b", "c", "d"];
show("pop", b.flatMap((x) => { b.pop(); return [x]; }));
show("left", b);

const c: number[] = [1, 2, 3];
show("emptied", c.flatMap((x) => { c.length = 0; return [x * 10]; }));

// shortened and grown again before the walk gets there: the new element is read
const d: number[] = [1, 2, 3, 4];
show("regrown", d.flatMap((x, i) => { if (i === 0) { d.length = 1; d.push(7); d.push(8); } return [x]; }));

// appended past the first length: not visited
const e: number[] = [1, 2];
show("appended", e.flatMap((x) => { e.push(x + 100); return [x]; }));

interface Rec { id: number }
const f: Rec[] = [{ id: 1 }, { id: 2 }, { id: 3 }];
show("records", f.flatMap((r, _i, self) => { self.splice(1, 2); return [r.id]; }));

function walk(list: number[], cut: number): number[] {
  return list.flatMap((x, i) => { if (i === cut) list.splice(cut); return [x]; });
}
for (let cut = 0; cut < 4; cut++) show("cut " + cut, walk([5, 6, 7, 8], cut));
