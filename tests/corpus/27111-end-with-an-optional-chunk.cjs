// end(chunk) where the chunk is a string only at run time, or nothing at all (ws's handshake refusals).
const net = require('net');
const texts = { 426: 'Upgrade Required' };
let left = 2;
// The two connections are independent, so their answers arrive in either order: each is kept and printed in turn.
const answers = [];
const server = net.createServer((socket) => {
  socket.once('data', (d) => {
    const body = texts[d.toString()];
    socket.end(body);
  });
});
server.listen(0, () => {
  for (const [i, code] of ['426', '1'].entries()) {
    const c = net.connect(server.address().port);
    let got = '';
    c.on('data', (d) => (got += d));
    c.on('end', () => {
      answers[i] = `${code} ${JSON.stringify(got)}`;
      if (--left > 0) return;
      for (const line of answers) console.log(line);
      server.close();
    });
    c.write(code);
  }
});
