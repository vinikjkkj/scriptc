// A typed read of a connect option holding another kind of value: Node goes on, the compiled program throws a TypeError
// that names the option. Untyped uses of the same value behave as Node's.
import type * as net from "node:net";

const bad = JSON.parse('{"host":5,"port":"443"}') as net.TcpNetConnectOpts;
console.log(`${bad.host}:${bad.port}`, bad.port === 443);
for (const read of [(): unknown => { const h: string | undefined = bad.host; return h; }, (): unknown => { const p: number = bad.port; return p; }]) {
  try {
    console.log(read());
  } catch (e) {
    console.log((e as Error).message);
  }
}
