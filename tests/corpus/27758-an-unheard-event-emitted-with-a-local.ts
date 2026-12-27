// An event nothing listens to is a no-op whatever its arguments are, a destructured local included.
import { EventEmitter } from "node:events";

async function answer(): Promise<{ status: number; rest: string }> {
  return { status: 200, rest: "tail" };
}

class Proxy extends EventEmitter {
  async connect(target: string): Promise<boolean> {
    const { status, rest } = await answer();
    const label = "to " + target;
    const heard = this.emit("proxyConnect", status, label);
    console.log(status, rest, label);
    return heard;
  }
}

new Proxy().connect("peer").then((heard) => console.log(heard));
