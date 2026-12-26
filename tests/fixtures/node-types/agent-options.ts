// agent-base's shape: connect options that extend Node's by members of their own, a constructor taking the package's
// options beside AgentOptions, and number accessors over the Agent's untyped ones. The options object is the caller's:
// what a method writes is seen by whoever handed it in.
import * as http from "node:http";
import type * as net from "node:net";

interface PlainOpts extends net.TcpNetConnectOpts {
  secureEndpoint: false;
  protocol?: string;
}
interface SecureOpts extends net.TcpNetConnectOpts {
  secureEndpoint: true;
  servername?: string;
}
type ConnectOpts = PlainOpts | SecureOpts;
type Options = { label?: string } & http.AgentOptions;

class Delegate extends http.Agent {
  label: string;
  port = 0;
  constructor(options?: Options) {
    super(options);
    this.label = options?.label ?? "none";
  }
  get defaultPort(): number {
    return this.port || 80;
  }
  set defaultPort(v: number) {
    this.port = v;
  }
  describe(options: ConnectOpts): string {
    if (options.secureEndpoint) options.servername = "changed";
    return `${options.host}:${options.port} ${options.secureEndpoint}`;
  }
}

const delegate = new Delegate({ label: "a", keepAlive: true });
const given: any = JSON.parse('{"host":"h","port":1,"secureEndpoint":true}');
console.log(delegate.label, delegate.defaultPort, delegate.describe(given), given.servername);
delegate.defaultPort = 8080;
console.log(delegate.defaultPort, new Delegate().label);
