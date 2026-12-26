// https.createServer(options) with the 'request' listener added afterwards.
const https = require('node:https');
const fs = require('node:fs');

const cert = fs.readFileSync('tests/fixtures/server/certs/localhost.pem');
const key = fs.readFileSync('tests/fixtures/server/certs/localhost-key.pem');

const server = https.createServer({ cert, key });
server.on('request', (req, res) => res.end('served ' + req.url));
server.listen(0, () => {
  const port = server.address().port;
  https.get({ port, path: '/late', rejectUnauthorized: false, agent: false }, (res) => {
    let body = '';
    res.on('data', (c) => (body += c));
    res.on('end', () => {
      console.log(res.statusCode, body);
      server.close();
    });
  });
});
