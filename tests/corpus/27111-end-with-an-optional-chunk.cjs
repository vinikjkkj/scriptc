// end(chunk) where the chunk is a string only at run time, or nothing at all (ws's handshake refusals).
const net = require('net');
const texts = { 426: 'Upgrade Required' };
let left = 2;
const server = net.createServer((socket) => {
  socket.once('data', (d) => {
    const body = texts[d.toString()];
    socket.end(body);
  });
});
server.listen(0, () => {
  for (const code of ['426', '1']) {
    const c = net.connect(server.address().port);
    let got = '';
    c.on('data', (d) => (got += d));
    c.on('end', () => {
      console.log(code, JSON.stringify(got));
      if (--left === 0) server.close();
    });
    c.write(code);
  }
});
