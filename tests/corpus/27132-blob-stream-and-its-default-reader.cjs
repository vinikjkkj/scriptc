const any = (v) => JSON.parse('0') || v;
(async () => {
  const b = new Blob(['ab', Buffer.from('cd'), '', new Blob(['ef'])]);
  const s = any(b).stream();
  console.log(typeof s, Object.prototype.toString.call(s), s.locked, typeof s.getReader, typeof s.cancel, );
  const r = s.getReader();
  console.log(s.locked, typeof r.read, typeof r.releaseLock, typeof r.cancel, typeof r.closed);
  for (;;) {
    const x = await r.read();
    console.log(x.done, x.value === undefined ? '-' : Object.prototype.toString.call(x.value) + Buffer.from(x.value).toString(), Buffer.isBuffer(x.value));
    if (x.done) break;
  }
  await r.closed;
  r.releaseLock();
  console.log(s.locked);
  const q = any(new Blob([])).stream().getReader();
  console.log((await q.read()).done);
  await q.cancel();
  await q.closed;
  q.releaseLock();
  q.read().catch((e) => console.log(e.name, e.code));
  const u = any(b).stream();
  u.getReader();
  try { u.getReader(); } catch (e) { console.log(e.name, e.code, e.message); }
  u.cancel().catch((e) => console.log(e.code));
  console.log(any(b).stream() === any(b).stream());
})();
