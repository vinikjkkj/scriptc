const http2 = require('http2');
const c = http2.connect('http://localhost:' + process.argv[2]);
c.on('error', (e) => console.log(' session error', e.code));
const only = process.argv[3];
const r = (() => {
  try {
    if (only === 'q-vcr') return c.request({ ':path': '/q-vcr', 'x-q': 'a\rb' });
    if (only === 'q-vlf') return c.request({ ':path': '/q-vlf', 'x-q': 'a\nb' });
    if (only === 'q-vnul') return c.request({ ':path': '/q-vnul', 'x-q': 'a\0b' });
    if (only === 'q-ncr') return c.request({ ':path': '/q-ncr', 'x\ra': 'v' });
    if (only === 'q-nlf') return c.request({ ':path': '/q-nlf', 'x\na': 'v' });
    if (only === 'q-nnul') return c.request({ ':path': '/q-nnul', 'x\0a': 'v' });
    return c.request({ ':path': '/' + only });
  } catch (e) {
    console.log(' client threw', e.code);
    return null;
  }
})();
if (r === null) process.exit(0);
let body = '';
r.setEncoding('utf8');
r.on('response', (h) => console.log(' got', h[':status'], JSON.stringify(h['x-a'] || 'absent'), JSON.stringify(h['x\ra'] || h['x\na'] || h['x\0a'] || 'absent')));
r.on('data', (d) => { body += d; });
r.on('error', (e) => console.log(' client error', e.code));
r.on('close', () => { console.log(' close', r.rstCode, JSON.stringify(body)); process.exit(0); });
r.end();
setTimeout(() => { console.log(' timeout'); process.exit(0); }, 4000);
