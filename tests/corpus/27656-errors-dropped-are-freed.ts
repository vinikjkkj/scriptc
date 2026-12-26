/* eslint-disable @typescript-eslint/no-explicit-any -- the point is errors seen as dynamic values and dropped */
// Errors that cross into dynamic code and are dropped, in every shape a property can lead back to them. The sanitized and audited
// lanes check that nothing is left; the output checks that nothing was taken early.
const asAny = (v: unknown): any => v;
const put = (d: any, key: string, value: unknown): void => {
  d[key] = value;
};

interface Holder {
  last: Error | undefined;
  note: string;
}

function plain(i: number): number {
  const d = asAny(new Error("plain" + i));
  return d.message.length;
}
function carrying(i: number): number {
  const d = asAny(new RangeError("carrying" + i));
  put(d, "body", { text: "x".repeat(64), i });
  return d.body.i;
}
function selfReferring(i: number): number {
  const d = asAny(new Error("self" + i));
  d.self = d;
  put(d, "list", [d, { again: d }]);
  return d.self.self.message.length;
}
function typedField(i: number): number {
  const e = new Error("field" + i);
  const d = asAny(e);
  const holder: Holder = { last: undefined, note: "n" + i };
  put(d, "request", { holder });
  holder.last = e;
  return d.request.holder.note.length + (holder.last === undefined ? 0 : 1);
}
function caused(i: number): number {
  const inner = new Error("inner" + i);
  const d = asAny(new Error("outer" + i, { cause: inner }));
  asAny(inner).parent = d;
  return d.cause.parent.message.length;
}

let total = 0;
for (let i = 0; i < 600; i++) total += plain(i) + carrying(i) + selfReferring(i) + typedField(i) + caused(i);
console.log(total);
