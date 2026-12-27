// f
interface Snap { readonly id: string; readonly opt?: string | undefined; readonly n: number }
interface Kept { readonly n: number; readonly ttl: number; readonly id: string; readonly opt?: string | undefined }
const show = (tag: string, k: Snap): void => {
  const loop: string[] = [];
  for (const x in k) loop.push(x);
  console.log(tag, Object.keys(k).join(","), JSON.stringify(k), JSON.stringify({ ...k }), loop.join(","));
};
const records = new Map<string, Kept>();
function put(s: Snap): void { records.set(s.id, { ...s, ttl: 7 }); }
function get(id: string): Kept | undefined { return records.get(id); }
const loaded = JSON.parse('{"ttl":1,"n":3,"id":"l"}') as Kept;
records.set(loaded.id, loaded);
show("loaded", loaded);
const seeds: Snap[] = [{ id: "p", n: 1 }];
seeds.push(JSON.parse('{"id":"j","n":4}') as Snap);
seeds.push(JSON.parse('{"zz":1,"n":5,"id":"z"}') as Snap);
for (const s of seeds) {
  put(s);
  const a = get(s.id);
  const b = get(s.id);
  if (a === undefined || b === undefined) continue;
  show("source " + s.id, s);
  show("kept " + s.id, a);
  console.log("same", a === b, a.ttl);
}
