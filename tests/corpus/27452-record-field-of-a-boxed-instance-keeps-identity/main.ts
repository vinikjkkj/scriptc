// A record field read off a class instance held as `unknown` is the field's own object, so two reads of it are ===,
// a Set finds it and an array holds it, and a write through one read is seen by the instance.
class Holder {
  rec = { a: 1 };
  other = { a: 1 };
}
const t = new Holder();
const s: any = t;
console.log(s.rec === s.rec, s.rec !== s.rec, s.rec === s.other);
const set = new Set<unknown>([s.rec]);
console.log(set.has(s.rec), set.has(s.other), [s.rec].indexOf(s.rec), [s.rec].includes(s.rec));
const held: unknown = s.rec;
console.log((held as { a: number }) === t.rec, held === s.rec);
t.rec.a = 7;
console.log(s.rec.a);
const r: any = s.rec;
r.a = 9;
console.log(t.rec.a, s.rec.a, r.a, r === s.rec);
s.rec = { a: 5 };
console.log(t.rec.a, r === s.rec, set.has(s.rec));
