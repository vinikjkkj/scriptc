// http.STATUS_CODES: computed keys, `in`, enumeration, identity, and the reason phrases a server writes by default.
const http = require('http');
const { STATUS_CODES } = require('node:http');

console.log(http.STATUS_CODES[426], STATUS_CODES['200'], http.STATUS_CODES[999]);
const code = 401;
console.log(http.STATUS_CODES[code], `HTTP/1.1 ${code} ${http.STATUS_CODES[code]}`);
console.log(418 in http.STATUS_CODES, 419 in http.STATUS_CODES, '508' in STATUS_CODES);
console.log(http.STATUS_CODES === STATUS_CODES, Object.keys(http.STATUS_CODES).length);
console.log(Object.entries(http.STATUS_CODES).map(([k, v]) => `${k}:${v}`).join('|'));
let count = 0;
for (const key in STATUS_CODES) count += STATUS_CODES[key].length > 0 ? 1 : 0;
console.log(count);

const server = http.createServer((req, res) => {
  res.writeHead(Number(req.url.slice(1)));
  res.end();
});
server.listen(0, () => {
  const { port } = server.address();
  const codes = [103 + 99, 418, 451, 511, 207];
  const next = (i) => {
    if (i === codes.length) {
      server.close();
      return;
    }
    http.get({ host: '127.0.0.1', port, path: `/${codes[i]}`, agent: false }, (res) => {
      console.log(res.statusCode, res.statusMessage);
      res.resume();
      res.on('end', () => next(i + 1));
    });
  };
  next(0);
});
