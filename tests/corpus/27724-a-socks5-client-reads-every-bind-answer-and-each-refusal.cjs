// A SOCKS5 client written as the `socks` package writes it, against a proxy that answers every shape: an IPv4, IPv6 or
// domain bind address, 0.0.0.0 (replaced by the proxy's `ipaddress`, which the options may not carry), port 0, an
// answer split over several segments, each refusal code, and a failing user/password exchange.
const net = require("net");

function reply(kind, code) {
  if (kind === "v4zero") return [5, code, 0, 1, 0, 0, 0, 0, 4, 56];
  if (kind === "v4") return [5, code, 0, 1, 127, 0, 0, 1, 4, 56];
  if (kind === "v6any") return [5, code, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 56];
  if (kind === "domain") return [5, code, 0, 3, 3, 97, 98, 99, 4, 56];
  return [5, code, 0, 1, 0, 0, 0, 0, 0, 0];
}

const server = net.createServer((socket) => {
  let kind = "";
  let step = 0;
  let buffer = Buffer.alloc(0);
  socket.on("error", () => {});
  socket.on("data", (data) => {
    buffer = Buffer.concat([buffer, data]);
    if (step === 0) {
      kind = buffer.subarray(1).toString();
      buffer = Buffer.alloc(0);
      step = 1;
      socket.write(Buffer.from([5, kind.startsWith("auth") ? 2 : 0]));
    } else if (step === 1 && kind.startsWith("auth")) {
      buffer = Buffer.alloc(0);
      step = 2;
      socket.write(Buffer.from([1, kind === "authfail" ? 1 : 0]));
      if (kind === "authfail") socket.end();
    } else {
      buffer = Buffer.alloc(0);
      const code = kind.startsWith("refuse") ? Number(kind.slice(6)) : 0;
      const bytes = reply(kind.replace("split-", ""), code);
      if (!kind.startsWith("split-")) {
        socket.end(Buffer.from(bytes));
        return;
      }
      let i = 0;
      const next = () => {
        socket.write(Buffer.from([bytes[i++]]));
        if (i < bytes.length) setTimeout(next, 2);
        else socket.end();
      };
      next();
    }
  });
});

function ipv4(n) {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

function ask(kind, options, done) {
  const socket = net.connect(server.address().port, "127.0.0.1", () => socket.write(Buffer.concat([Buffer.from([5]), Buffer.from(kind)])));
  let step = 0;
  let buffer = Buffer.alloc(0);
  const fail = (message) => {
    console.log(kind, "error", message);
    socket.destroy();
  };
  socket.on("error", (e) => console.log(kind, "socket", e.code));
  socket.on("close", () => done());
  socket.on("data", (data) => {
    buffer = Buffer.concat([buffer, data]);
    if (step === 0) {
      const method = buffer[1];
      buffer = Buffer.alloc(0);
      step = method === 2 ? 1 : 2;
      socket.write(Buffer.from(method === 2 ? [1, 1, 117, 1, 112] : [5, 1, 0, 1, 127, 0, 0, 1, 0, 80]));
    } else if (step === 1) {
      if (buffer[1] !== 0) return fail("Socks5 Authentication failed");
      buffer = Buffer.alloc(0);
      step = 2;
      socket.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 0, 80]));
    } else {
      if (buffer.length < 5) return;
      if (buffer[1] !== 0) return fail(`Socks5 proxy rejected connection - ${buffer[1]}`);
      const type = buffer[3];
      const size = type === 1 ? 10 : type === 4 ? 22 : 7 + buffer[4];
      if (buffer.length < size) return;
      let remoteHost;
      if (type === 1) {
        remoteHost = { port: buffer.readUInt16BE(8), host: ipv4(buffer.readUInt32BE(4)) };
        if (remoteHost.host === "0.0.0.0") {
          remoteHost.host = options.proxy.ipaddress;
        }
      } else if (type === 4) {
        remoteHost = { port: buffer.readUInt16BE(20), host: buffer.subarray(4, 20).toString("hex") };
      } else {
        remoteHost = { port: buffer.readUInt16BE(5 + buffer[4]), host: buffer.subarray(5, 5 + buffer[4]).toString() };
      }
      console.log(kind, "bound", JSON.stringify(remoteHost), String(remoteHost.host));
      socket.end();
    }
  });
}

const kinds = ["v4zero", "v4", "v6any", "domain", "port0", "split-v4zero", "split-v6any", "split-domain",
  "refuse1", "refuse2", "refuse3", "refuse4", "refuse5", "refuse6", "refuse7", "refuse8", "authok", "authfail"];

server.listen(0, "127.0.0.1", () => {
  const options = JSON.parse('{"proxy":{"host":"127.0.0.1","type":5}}');
  let i = 0;
  const next = () => {
    if (i === kinds.length) {
      server.close();
      return;
    }
    ask(kinds[i++], options, next);
  };
  next();
});
