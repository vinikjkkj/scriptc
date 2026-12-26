// An interface that extends a class is the instance under its public face: Object.defineProperty on it leaves its
// generic method a value that binds, applies and passes on as before.
import { EventEmitter } from "node:events";
interface Events {
  ping: (n: number) => void;
  msg: (s: string) => void;
}
class ClientImpl extends EventEmitter {
  public name = "client";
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
type Emit = (event: string, payload: unknown) => boolean;
function pass(emit: Emit): boolean {
  return emit("msg", "passed");
}
const client = new ClientImpl() as unknown as Client;
Object.defineProperty(client, "hidden", { value: 41, enumerable: false });
client.on("ping", (n: number) => console.log("ping", n));
client.on("msg", (s: string) => console.log("msg", s));
const bound = client.emit.bind(client) as unknown as Emit;
console.log(bound("ping", 1));
console.log(pass(bound));
console.log(client.emit.apply(client, ["ping", 2]));
console.log(client.emit("ping", 3), client.name);
