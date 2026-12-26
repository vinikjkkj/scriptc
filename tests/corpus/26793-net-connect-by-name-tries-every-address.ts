// A host name is dialed address by address on every form of connect, as Node 24's autoSelectFamily does: a server
// on only one of the two loopback addresses is reached through "localhost" from a run-time options record, from
// socket.connect and from net.connect; a `family` narrows the dial to one address.
import * as net from "node:net";

const box = (v: unknown): any => v;

function once(label: string, open: () => net.Socket): Promise<void> {
  return new Promise<void>((done) => {
    let got = "";
    let code = "";
    const s = open();
    s.on("data", (d: Buffer) => { got += String(d); });
    s.on("error", (e) => { code = String((e as NodeJS.ErrnoException).code); });
    s.on("close", () => {
      console.log(label, got, code);
      done();
    });
  });
}

async function against(bind: string): Promise<void> {
  const server = net.createServer((c) => {
    c.on("error", () => {});
    c.end("hello");
  });
  await new Promise<void>((ready) => server.listen(0, bind, () => ready()));
  const port = (server.address() as { port: number }).port;
  const record = (extra: Record<string, unknown>): any => {
    const o: any = box({ host: "localhost", port });
    for (const k of Object.keys(extra)) o[k] = extra[k];
    return o;
  };
  await once(bind + " record", () => net.connect(record({})));
  await once(bind + " record attempt budget", () => net.createConnection(record({ autoSelectFamilyAttemptTimeout: 500 })));
  await once(bind + " record on a socket", () => { const s = new net.Socket(); s.connect(record({})); return s; });
  await once(bind + " socket port host", () => { const s = new net.Socket(); s.connect(port, "localhost"); return s; });
  await once(bind + " socket port", () => { const s = new net.Socket(); s.connect(port); return s; });
  await once(bind + " port host", () => net.connect(port, "localhost"));
  await once(bind + " literal", () => net.connect({ port, host: "localhost" }));
  await once(bind + " family 4", () => net.connect(record({ family: 4 })));
  await once(bind + " family 6", () => net.connect(record({ family: 6 })));
  const resolver = (all: boolean) => (host: string, options: unknown, callback: any): void => {
    console.log("lookup", host, JSON.stringify(options));
    if (all) callback(null, [{ address: bind, family: bind === "::1" ? 6 : 4 }]);
    else callback(null, bind, bind === "::1" ? 6 : 4);
  };
  await once(bind + " lookup for localhost", () => net.connect(record({ lookup: box(resolver(true)) })));
  await once(bind + " lookup, one address", () => net.connect(record({ lookup: box(resolver(false)), autoSelectFamily: false })));
  for (const hints of [1, "x"]) {
    try {
      net.connect(record({ hints }));
      console.log("accepted", hints);
    } catch (e) {
      console.log((e as NodeJS.ErrnoException).code, (e as Error).message);
    }
  }
  await new Promise<void>((closed) => server.close(() => closed()));
}

async function main(): Promise<void> {
  await against("127.0.0.1");
  await against("::1");
}
main();
