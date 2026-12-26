// Node's connect options extended with a literal tag and optional members (agent-base's AgentConnectOpts) stay
// Node's object: every key the program put there survives, unknown ones included.
import type { ConnectionOptions } from "node:tls";

interface Tagged extends ConnectionOptions { secureEndpoint: true; protocol?: string; port: number }

function show(o: Tagged): void {
  const all = { ...o };
  console.log(o.host, o.port, o.secureEndpoint, o.protocol ?? "-", Object.keys(all).join());
}
show(JSON.parse('{"secureEndpoint":true,"host":"a","port":443,"protocol":"https:","mine":1}') as Tagged);
show({ secureEndpoint: true, host: "b", port: 8443, servername: undefined });
