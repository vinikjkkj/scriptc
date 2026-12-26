const http = require('http');

const kAborted = Symbol('kAborted');
const kOwner = Symbol('kOwner');

function mark(stream, owner) {
  stream[kAborted] = true;
  stream[kOwner] = owner;
  console.log(stream[kAborted], stream[kOwner].name, kAborted in stream);
}

const server = http.createServer((req, res) => res.end('ok'));
server.listen(0, () => {
  const req = http.request({ port: server.address().port, host: '127.0.0.1' }, (res) => {
    res.resume();
    res.on('end', () => {
      console.log('end', holder.r[kAborted]);
      server.close();
    });
  });
  const holder = JSON.parse('{}');
  holder.r = req;
  console.log(holder.r[kAborted]);
  mark(holder.r, { name: 'w' });
  req.end();
});
