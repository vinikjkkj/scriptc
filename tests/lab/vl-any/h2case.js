const http2 = require('http2');
const cases = { ok: ['x-a', 'fine'], crlf: ['x-a', 'a\r\nb'], lf: ['x-a', 'a\nb'], cr: ['x-a', 'a\rb'], nul: ['x-a', 'a\0b'], namelf: ['x\na', 'v'], lead: ['x-a', ' padded '] };
const server = http2.createServer((req, res) => {
  const [k, v] = cases[req.url.slice(1)];
  res.on('error', (e) => console.log(' server res error', e.code));
  res.on('close', () => console.log(' server res close', res.writableFinished));
  try { res.setHeader(k, v); } catch (e) { console.log(' server throws', e.code); }
  try { res.end('body'); console.log(' server end returned, headersSent', res.headersSent); } catch (e) { console.log(' end throws', e.code); }
});
server.listen(0, () => {
  const c = http2.connect('http://localhost:' + server.address().port);
  const names = Object.keys(cases);
  const next = () => {
    const n = names.shift();
    if (!n) { c.close(); server.close(); return; }
    console.log(n);
    const r = c.request({ ':path': '/' + n });
    let body = '';
    r.setEncoding('utf8');
    r.on('response', (h) => console.log(' got', h[':status'], JSON.stringify(h['x-a'])));
    r.on('data', (d) => { body += d; });
    r.on('error', (e) => console.log(' client error', e.code, e.message));
    r.on('close', () => { console.log(' client close rst', r.rstCode, JSON.stringify(body)); setTimeout(next, 100); });
  };
  next();
});
setTimeout(() => process.exit(0), 5000).unref();
