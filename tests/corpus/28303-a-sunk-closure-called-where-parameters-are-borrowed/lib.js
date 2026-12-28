// An untyped module in the shape of a database row decoder: every cell hands the callback a plain object and a closure over values made at
// run time. The closure is only called by the sunk callback, so what it captured travels as arguments, and those are read after the call.
function field(i) {
  return {
    type: i % 5 === 4 ? "BLOB" : "T" + (i % 3),
    length: i,
    text: function () {
      return "text " + i;
    },
  };
}

export function cells(cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const tag = "tag-" + i;
    const parts = ["p" + i, tag];
    const box = { v: "box-" + i };
    const next = () => tag + ":" + parts.join("+") + ":" + box.v;
    out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    out.push(tag + " " + parts[1] + " " + box.v);
  }
  return out;
}

export function lastUse(cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const tag = "last-" + i;
    out.push(cast({ type: f.type, length: f.length, text: f.text }, () => tag));
  }
  return out;
}
