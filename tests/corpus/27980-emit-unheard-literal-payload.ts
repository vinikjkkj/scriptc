// An emit nobody hears builds nothing anyone can see; heard, the payload, order and count are Node's.
// A listener writing through the payload's record is docs/sonnet-queue.md (ram10), not asserted here.
import { EventEmitter } from "node:events";

type Node_ = { tag: string; n: number };

class Bus extends EventEmitter {
  reads = 0;
  get seq(): number {
    this.reads += 1;
    return this.reads;
  }
  forward(node: Node_, frame: Uint8Array): boolean {
    return this.emit("out", { node, frame });
  }
  pair(a: number, b: string): boolean {
    return this.emit("pair", [a, b], { a, b });
  }
  viaGetter(): boolean {
    return this.emit("got", { seq: this.seq });
  }
  fail(err: Error): boolean {
    return this.emit("error", err);
  }
}

const bus = new Bus();
const node: Node_ = { tag: "iq", n: 1 };
const frame = new Uint8Array([1, 2, 3]);

console.log("none", bus.forward(node, frame), bus.pair(1, "x"), bus.viaGetter(), bus.reads);

const one = (e: any): void => {
  console.log("one", e.node.tag, e.node.n, e.frame.length);
};
bus.on("out", one);
console.log("heard", bus.forward(node, frame), node.n);

bus.on("out", (e: any) => {
  const f = e.frame as Uint8Array;
  f[0] = f[0]! + 1;
  console.log("two", e.node.n, frame[0]);
});
console.log("both", bus.forward(node, frame), node.n);

bus.off("out", one);
bus.removeAllListeners("out");
console.log("removed", bus.forward(node, frame), node.n);

bus.once("out", (e: any) => console.log("once", e.node.n));
console.log("first", bus.forward(node, frame));
console.log("second", bus.forward(node, frame));

const self = (e: any): void => {
  console.log("self", e.node.tag);
  bus.off("out", self);
};
bus.on("out", self);
bus.on("out", () => console.log("after self"));
console.log("run", bus.forward(node, frame));
console.log("run", bus.forward(node, frame), bus.listenerCount("out"));

bus.on("pair", (list: any, obj: any) => console.log("pair", list[0], list[1], obj.a, obj.b));
console.log("paired", bus.pair(2, "y"));

try {
  bus.fail(new Error("unheard"));
} catch (e) {
  console.log("threw", (e as Error).message);
}
bus.on("error", (e: Error) => console.log("caught", e.message));
console.log("error heard", bus.fail(new Error("heard")));
