// The hooks Node's stream takes as assigned properties, called by name: `d._final(cb)` and `d._write(...)` from a
// deferred callback (createWebSocketStream's shape), and 'finish' after a completed _final even when it destroys.
const { Duplex, PassThrough, Transform, Writable } = require("stream");

function retrying() {
  let n = 0;
  const duplex = new Duplex({ objectMode: false });
  duplex._final = function (callback) {
    if (n++ === 0) { process.nextTick(function again() { duplex._final(callback); }); return; }
    console.log("final", n); callback();
  };
  duplex._read = function () {};
  duplex._write = function (chunk, encoding, callback) {
    if (n === 0 && String(chunk) === "a") { process.nextTick(function again() { duplex._write("b", encoding, callback); }); return; }
    console.log("write", String(chunk)); callback();
  };
  duplex.on("finish", () => console.log("retry finish"));
  duplex.write("a"); duplex.end();
  return duplex;
}

function finalThenDestroy(tag, later) {
  const d = new Duplex({ read() {}, write(c, e, cb) { cb(); } });
  d._final = function (callback) { if (later) setImmediate(() => { callback(); d.destroy(); }); else { callback(); d.destroy(); } };
  d.on("finish", () => console.log(tag, "finish"));
  d.on("close", () => console.log(tag, "close"));
  d.on("data", () => {});
  return d;
}

function watch(tag, t) {
  t.on("finish", () => console.log(tag, "finish"));
  t.on("close", () => console.log(tag, "close", t.writableFinished));
  return t;
}

// Each case starts when the one before it has closed: two cases on clock delays print in either order when the loop stalls.
const cases = [
  () => {
    const a = finalThenDestroy("sync", false);
    a.on("end", () => { console.log("sync end"); a.end(); });
    a.push(null);
    return a;
  },
  () => { const b = finalThenDestroy("later", true); b.end(); return b; },
  () => {
    const c = watch("option", new Duplex({ read() {}, write(x, e, cb) { cb(); }, final(cb) { cb(); this.destroy(); } }));
    c.end();
    return c;
  },
  () => { const p = watch("pass", new PassThrough()); p.end(); p.destroy(); return p; },
  () => { const t = watch("transform", new Transform({ transform(c, e, cb) { cb(); } })); t.end(); t.destroy(); return t; },
  // without a _final, end() followed by destroy() reports no 'finish'
  () => { const w = watch("plain", new Writable({ write(c, e, cb) { cb(); } })); w.write("a"); w.end("b"); w.destroy(); return w; },
];
function run(i) {
  if (i < cases.length) cases[i]().on("close", () => setImmediate(run, i + 1));
}
retrying().on("finish", () => setImmediate(run, 0));
