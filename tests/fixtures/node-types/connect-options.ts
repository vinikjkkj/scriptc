// Node's net / tls connect-option types are the checked-dynamic object: what a program stores in one is what it reads
// back, key for key.
import * as net from "node:net";
import * as tls from "node:tls";

interface HttpConnectOpts extends net.TcpNetConnectOpts { secureEndpoint: false; protocol?: string }
interface HttpsConnectOpts extends tls.ConnectionOptions { secureEndpoint: true; protocol?: string; port: number }
type AgentConnectOpts = HttpConnectOpts | HttpsConnectOpts;
type Both = net.TcpNetConnectOpts & tls.ConnectionOptions;

function omit<T extends object>(obj: T, ...keys: string[]): { [P in keyof T]?: T[P] } {
  const ret: any = {};
  for (const key in obj) if (!keys.includes(key)) ret[key] = (obj as any)[key];
  return ret;
}

class Holder { options!: Partial<Both>; }

function agent(options: AgentConnectOpts): void {
  const connectOpts = { ...options, secureEndpoint: options.secureEndpoint === true };
  console.log(connectOpts.host, connectOpts.port, connectOpts.secureEndpoint, Object.keys(connectOpts).join());
  const h = new Holder();
  h.options = options;
  console.log((h.options as any) === (options as any), "host" in h.options, "path" in h.options, "servername" in h.options);
  console.log(Object.keys(omit(options, "protocol", "host")).join());
}
agent(JSON.parse('{"secureEndpoint":false,"host":"a","port":80,"protocol":"http:","mine":1}') as AgentConnectOpts);
agent({ secureEndpoint: true, host: "b", port: 443, servername: undefined, rejectUnauthorized: false });

function patterns(o: Both): void {
  const { host, port, secureContext = undefined, ...rest } = o;
  console.log(host, port, secureContext === undefined, Object.keys(rest).join(), "host" in rest, rest.servername);
  const { ...all } = o;
  console.log(Object.keys(all).join(), (all as any) === (o as any));
  delete (all as any).mine;
  console.log("mine" in all, "mine" in o, "servername" in o, "ca" in o);
}
patterns(JSON.parse('{"host":"h","port":1,"servername":"s","mine":2,"z":3}') as Both);
patterns({ host: "b", port: 2, servername: undefined });

let calls = 0;
const withGetter: tls.ConnectionOptions = { host: "g", get port() { calls++; return 5; }, servername: "x" };
const { port: got, ...others } = withGetter;
console.log(got, calls, Object.keys(others).join());
const copy = { ...withGetter, extra: true };
console.log(copy.port, calls, Object.keys(copy).join(), JSON.stringify(copy));

const nc: net.NetConnectOpts = { port: 1, host: "c" };
console.log(Object.keys(nc).join(), "path" in nc);

// one options object, two connections: neither writes into it
const server = net.createServer((c) => c.end("hi\n"));
server.listen(0, () => {
  const shared: net.TcpNetConnectOpts = { host: "127.0.0.1", port: (server.address() as net.AddressInfo).port, noDelay: true };
  const before = Object.keys(shared).join();
  let open = 2;
  const done = (): void => {
    if (--open > 0) return;
    console.log(Object.keys(shared).join() === before, "timeout" in shared);
    server.close();
  };
  const first = net.connect(shared);
  const second = new net.Socket();
  second.connect(shared);
  for (const s of [first, second]) {
    s.on("data", (d) => process.stdout.write(String(d)));
    s.on("end", done);
  }
});
