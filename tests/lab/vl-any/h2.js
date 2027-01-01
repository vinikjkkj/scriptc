const http2 = require('http2');
const server = http2.createServer((req, res) => {
  if (req.url === '/crlf') res.setHeader('x-a', 'a\r\nb');
  if (req.url === '/lf') res.setHeader('x-a', 'a\nb');
  if (req.url === '/nul') res.setHeader('x-a', 'a\0b');
  if (req.url === '/head') res.writeHead(200, { 'x-a': 'a\nb' });
  if (req.url === '/namelf') res.setHeader('x\na', 'v');
  if (req.url === '/lead') res.setHeader('x-a', ' padded ');
  console.log(' server set', req.url);
  res.end('body');
});
const names = ['crlf', 'lf', 'nul', 'head', 'namelf', 'lead'];
server.listen(0, () => {
  const c = http2.connect('http://localhost:' + server.address().port);
  const next = () => {
    const n = names.shift();
    if (!n) { c.close(); server.close(); return; }
    console.log(n);
    const r = c.request({ ':path': '/' + n });
    let body = '';
    r.setEncoding('utf8');
    r.on('response', (h) => console.log(' got', h[':status'], JSON.stringify(h['x-a'] || 'absent')));
    r.on('data', (d) => { body += d; });
    r.on('error', (e) => console.log(' client error', e.code));
    r.on('close', () => { console.log(' client close', r.rstCode, JSON.stringify(body)); setTimeout(next, 100); });
  };
  next();
});
setTimeout(() => process.exit(0), 5000).unref();
