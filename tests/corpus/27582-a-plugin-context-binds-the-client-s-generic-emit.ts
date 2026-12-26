// A client interface over its class, members defined on it at run time, and its generic emit bound into the context
// object each plugin is set up with.
import { EventEmitter } from "node:events";
interface Events {
  ping: (n: number) => void;
  msg: (s: string) => void;
}
class ClientImpl extends EventEmitter {
  public emit<K extends keyof Events>(event: K, payload: Parameters<Events[K]>[0]): boolean;
  public emit(event: string, ...args: unknown[]): boolean;
  public emit(event: string, ...args: unknown[]): boolean {
    return super.emit(event, ...args);
  }
}
interface Client<P = {}> extends ClientImpl {
  emit<K extends keyof (Events & P)>(
    event: K,
    payload: Parameters<Extract<(Events & P)[K], (...args: never[]) => unknown>>[0],
  ): boolean;
}
interface Context {
  client: Client;
  emit: (event: string, payload: unknown) => boolean;
}
interface Plugin {
  name: string;
  setup: (context: Context) => number;
}
function install(client: Client, plugin: Plugin): void {
  const context: Context = { client, emit: client.emit.bind(client) as unknown as Context["emit"] };
  const instance = plugin.setup(context);
  Object.defineProperty(client, plugin.name, { get: () => instance, enumerable: true, configurable: false });
}
const client = new ClientImpl() as unknown as Client;
client.on("ping", (n: number) => console.log("ping", n));
client.on("msg", (s: string) => console.log("msg", s));
install(client, {
  name: "first",
  setup: (context) => {
    console.log(context.emit("ping", 1));
    return 10;
  },
});
install(client, {
  name: "second",
  setup: (context) => {
    console.log(context.emit("msg", "two"));
    return 20;
  },
});
const exposed = client as unknown as Record<string, number>;
console.log(exposed["first"], exposed["second"]);
