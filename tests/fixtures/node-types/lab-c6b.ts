import { EventEmitter } from "node:events";

class Proxying extends EventEmitter {
  go(n: number): void {
    this.emit("proxyConnect", n, "x");
  }
}
const p = new Proxying();
p.on("proxyConnect", (n: number, s: string) => console.log("got", n, s));
p.go(1);
