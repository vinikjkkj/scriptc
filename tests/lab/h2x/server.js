const http2 = require('http2');
const server = http2.createServer((req, res) => {
  const p = req.url;
  try {
    if (p === '/r-vcr') res.setHeader('x-a', 'a\rb');
    if (p === '/r-vlf') res.setHeader('x-a', 'a\nb');
    if (p === '/r-vnul') res.setHeader('x-a', 'a\0b');
    if (p === '/r-ncr') res.setHeader('x\ra', 'v');
    if (p === '/r-nlf') res.setHeader('x\na', 'v');
    if (p === '/r-nnul') res.setHeader('x\0a', 'v');
    if (p === '/w-vlf') res.writeHead(200, { 'x-a': 'a\nb' });
    if (p === '/w-nlf') res.writeHead(200, { 'x\na': 'v' });
  } catch (e) {
    console.log(' server threw', p, e.code);
  }
  if (p.startsWith('/q-')) console.log(' server got', p, JSON.stringify(req.headers['x-q'] || 'absent'), JSON.stringify(req.headers['x\ra'] || req.headers['x\na'] || req.headers['x\0a'] || 'absent'));
  res.end('body');
});
server.listen(Number(process.argv[2]));
setTimeout(() => process.exit(0), 40000);
