import * as http from "node:http";

class Proxying extends http.Agent {
  go(n: number): void {
    this.emit("proxyConnect", n, "x");
    this.emit("proxyConnect", n + 1, "y");
    console.log(this.emit("nobody", 1, 2));
  }
}
const agent = new Proxying();
agent.on("proxyConnect", (n: number, s: string) => console.log("got", n, s));
agent.once("proxyConnect", (n: number) => console.log("once", n));
agent.go(1);
console.log(agent.listenerCount("proxyConnect"));
