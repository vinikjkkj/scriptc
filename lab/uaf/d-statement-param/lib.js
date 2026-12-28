export function run(cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = { type: i % 5 === 4 ? "BLOB" : "T", length: i, text: function () { return "text " + i; } };
    const next = () => "both " + i + " " + n;
    if (i % 2 === 0) out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    else out.push(next());
  }
  return out;
}
