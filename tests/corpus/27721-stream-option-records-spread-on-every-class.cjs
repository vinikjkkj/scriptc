// Stream constructors given a spread or computed option record: every class takes it, and `this` in a hook is the stream.
const { Readable, Writable, Duplex, Transform, PassThrough } = require("stream");
const extra = { highWaterMark: 16 };
let n = 0;
const r = new Readable({ ...extra, read() { this.push(n++ < 2 ? "x" + n : null); } });
r.on("data", (d) => console.log(String(d)));
r.on("end", () => console.log("end"));

function readable(o) { return new Readable({ ...o }); }
const r2 = readable({ read(size) { console.log("size", size, typeof this, typeof this.push); this.push(null); } });
r2.on("data", () => {});
r2.on("end", () => console.log("end2"));

function all(o) {
  const w = new Writable({ ...o, write(c, e, cb) { console.log("w", String(c)); cb(); } });
  w.on("finish", () => console.log("w finish"));
  w.end("one");
  const d = new Duplex({ ...o, read() {}, write(c, e, cb) { console.log("d", String(c)); cb(); } });
  d.on("finish", () => console.log("d finish"));
  d.end("two");
  const t = new Transform({ ...o, transform(c, e, cb) { cb(null, String(c).toUpperCase()); } });
  t.on("data", (x) => console.log("t", String(x)));
  t.end("three");
  const p = new PassThrough({ ...o });
  p.on("data", (x) => console.log("p", String(x)));
  p.end("four");
}
all(extra);
