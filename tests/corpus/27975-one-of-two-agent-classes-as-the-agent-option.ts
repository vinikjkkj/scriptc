// `useSocks ? socks : connect` as the `agent` option: the request goes through the proxy of the class the value has when it
// runs, whatever its declared type says. Every proxy counts the tunnels it served.
import * as http from "node:http";
import * as net from "node:net";
import type { Duplex } from "node:stream";

const served = { connect: 0, socks: 0 };
let targetPort = 0;
let connectPort = 0;
let socksPort = 0;

const target = http.createServer((q, r) => { r.end("hello " + q.url); });

const connectProxy = net.createServer((c) => {
  c.once("data", () => {
    served.connect++;
    const up = net.connect(targetPort, "127.0.0.1", () => {
      c.write("HTTP/1.1 200 Connection established\r\n\r\n");
      c.pipe(up);
      up.pipe(c);
    });
  });
});

const socksProxy = net.createServer((c) => {
  c.once("data", () => {
    c.write(Buffer.from([5, 0]));
    c.once("data", () => {
      served.socks++;
      const up = net.connect(targetPort, "127.0.0.1", () => {
        c.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
        c.pipe(up);
        up.pipe(c);
      });
    });
  });
});

type Created = (err: Error | null, socket: Duplex) => void;

class ConnectAgent extends http.Agent {
  made = 0;
  createConnection(_options: http.ClientRequestArgs, callback?: Created): Duplex | null | undefined {
    this.made++;
    const socket = net.connect(connectPort, "127.0.0.1", () => {
      socket.once("data", () => callback!(null, socket));
      socket.write("CONNECT 127.0.0.1:" + targetPort + " HTTP/1.1\r\n\r\n");
    });
    return undefined;
  }
}

class SocksAgent extends http.Agent {
  made = 0;
  createConnection(_options: http.ClientRequestArgs, callback?: Created): Duplex | null | undefined {
    this.made++;
    const socket = net.connect(socksPort, "127.0.0.1", () => {
      socket.once("data", () => {
        socket.once("data", () => callback!(null, socket));
        const hello = Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 0, 0]);
        hello.writeUInt16BE(targetPort, 8);
        socket.write(hello);
      });
      socket.write(Buffer.from([5, 1, 0]));
    });
    return undefined;
  }
}

// TypeScript reduces `ConnectAgent | Inheriting` and `ConnectAgent | Overriding` to the base class
class Inheriting extends ConnectAgent {}
class Overriding extends ConnectAgent {
  createConnection(_options: http.ClientRequestArgs, callback?: Created): Duplex | null | undefined {
    this.made += 100;
    const socket = net.connect(socksPort, "127.0.0.1", () => {
      socket.once("data", () => {
        socket.once("data", () => callback!(null, socket));
        const hello = Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 0, 0]);
        hello.writeUInt16BE(targetPort, 8);
        socket.write(hello);
      });
      socket.write(Buffer.from([5, 1, 0]));
    });
    return undefined;
  }
}

function read(label: string, done: () => void): (res: http.IncomingMessage) => void {
  return (res) => {
    let body = "";
    res.on("data", (d: Buffer) => (body += d.toString()));
    res.on("end", () => {
      console.log(label, res.statusCode, body, "connect", served.connect, "socks", served.socks);
      done();
    });
  };
}

function url(path: string): string {
  return "http://127.0.0.1:" + targetPort + path;
}

function pick(socks: boolean): ConnectAgent | SocksAgent {
  return socks ? new SocksAgent() : new ConnectAgent();
}

class Config {
  agent: ConnectAgent | SocksAgent | undefined;
  constructor(agent: ConnectAgent | SocksAgent | undefined) {
    this.agent = agent;
  }
}

async function main(): Promise<void> {
  for (const socks of [false, true]) {
    const direct = new ConnectAgent();
    const other = new SocksAgent();
    await new Promise<void>((done) => { http.get(url("/direct"), { agent: socks ? other : direct }, read("direct", done)); });
    console.log("made", direct.made, other.made);

    const held = pick(socks);
    await new Promise<void>((done) => { http.get({ host: "127.0.0.1", port: targetPort, path: "/const", agent: held }, read("const", done)); });
    console.log("same", held.made, held instanceof ConnectAgent, held instanceof SocksAgent, held instanceof http.Agent);

    await new Promise<void>((done) => { http.request(url("/returned"), { agent: pick(socks) }, read("returned", done)).end(); });

    const config = new Config(pick(socks));
    await new Promise<void>((done) => {
      http.request({ host: "127.0.0.1", port: targetPort, path: "/field", agent: config.agent }, read("field", done)).end();
    });

    const absent: ConnectAgent | SocksAgent | undefined = socks ? pick(false) : undefined;
    await new Promise<void>((done) => { http.get(url("/maybe"), { agent: absent }, read("maybe", done)); });

    const nulled: ConnectAgent | SocksAgent | null = socks ? null : pick(true);
    await new Promise<void>((done) => { http.get(url("/nulled"), { agent: nulled ?? undefined }, read("nulled", done)); });

    const off: ConnectAgent | SocksAgent | false = socks ? pick(true) : false;
    await new Promise<void>((done) => { http.get(url("/off"), { agent: off }, read("off", done)); });

    const inherited: ConnectAgent | Inheriting = socks ? new Inheriting() : new ConnectAgent();
    await new Promise<void>((done) => { http.get(url("/inherited"), { agent: inherited }, read("inherited", done)); });
    console.log("inherited", inherited.made, inherited instanceof Inheriting);

    const narrowed: ConnectAgent = socks ? new Overriding() : new ConnectAgent();
    await new Promise<void>((done) => { http.get(url("/overridden"), { agent: narrowed }, read("overridden", done)); });
    console.log("overridden", narrowed.made, narrowed instanceof Overriding);
  }
  process.exit(0);
}

target.listen(0, "127.0.0.1", () => {
  targetPort = (target.address() as { port: number }).port;
  connectProxy.listen(0, "127.0.0.1", () => {
    connectPort = (connectProxy.address() as { port: number }).port;
    socksProxy.listen(0, "127.0.0.1", () => {
      socksPort = (socksProxy.address() as { port: number }).port;
      void main();
    });
  });
});
