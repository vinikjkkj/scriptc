// A function member of a record cast from a dynamic object is adapted at its first read, not at the cast: it must be one closure however
// often it is read, survive being held, copied, enumerated and crossing back, and a ring through it must still be collected.
interface Field { type: string; length: number; string(): string; buffer(): number | null; geometry(): unknown }
function make(n: number): unknown {
  const o = JSON.parse('{"type":"x","length":1}');
  o.type = 'BLOB';
  o.string = function () { return 's' + n; };
  o.buffer = function () { return n; };
  o.geometry = function () { return null; };
  return o;
}
function use(f: Field): string { return f.string(); }
let got: Field | undefined;
const take: any = (f: Field): void => { got = f; };
function cast(v: unknown): Field { take(v); return got as Field; }
const never = cast(make(1));
console.log('never', never.type, never.length);
const r = cast(make(2));
console.log('twice', r.buffer(), r.buffer());
console.log('identity', r.buffer === r.buffer, r.string === r.string);
const held = r.string;
const later = cast(make(3));
const heldUnread = later.buffer;
console.log('held', held(), heldUnread(), later.buffer === heldUnread);
const list: Field[] = [cast(make(4)), cast(make(5))];
console.log('array', list.map((f) => f.string()).join(), list[0].buffer(), use(list[1]));
const s = cast(make(6));
console.log('keys', Object.keys(s).join());
console.log('spread', Object.keys({ ...s }).join(), { ...s }.string());
console.log('entries', Object.entries(cast(make(7))).map(([k, v]) => k + ':' + typeof v).join());
console.log(cast(make(9)));
const u = make(10) as unknown;
const back = cast(u) as unknown as Record<string, unknown>;
console.log('back', Object.keys(back).join(), typeof back.string);
let sum = 0;
for (let i = 0; i < 20000; i++) { const f = cast(make(i)); if (i % 3 === 0) sum += f.buffer() ?? 0; }
console.log('churn', sum);
const echo: any = (x: any) => x;
const e = echo(cast(make(11)));
console.log('dyn', typeof e.string, e.string(), e.buffer());
function ring(n: number): number {
  const o = make(n) as any;
  const f = cast(o);
  o.self = f;
  return n;
}
let t = 0;
for (let i = 0; i < 20000; i++) t += ring(i);
console.log('ring', t);
