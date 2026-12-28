// A listener that only forwards its arguments into another event: unheard it shows nothing, heard it hands on the
// same values. A listener writing through the forwarded record is docs/sonnet-queue.md (ram10), not asserted here.
import { EventEmitter } from "node:events";

type Node_ = { tag: string; attrs: { id: string }; content: number[] };

class Transport extends EventEmitter {
  send(node: Node_, frame: Uint8Array): void {
    this.emit("node_out", node, frame);
  }
}

class Client extends EventEmitter {
  constructor(t: Transport) {
    super();
    t.on("node_out", (node, frame) => this.emit("debug_node_out", { node, frame }));
    t.on("node_out", (node, frame) => {
      this.emit("debug_again", { node, frame });
    });
  }
}

const t = new Transport();
const c = new Client(t);
const node: Node_ = { tag: "iq", attrs: { id: "1" }, content: [1, 2] };
const frame = new Uint8Array([9, 8]);

t.send(node, frame);
console.log("unheard", node.attrs.id, node.content.length, t.listenerCount("node_out"));

c.on("debug_node_out", (e: any) => {
  const f = e.frame as Uint8Array;
  f[0] = f[0]! + 1;
  console.log("heard", e.node.tag, e.node.attrs.id, e.node.content.join(","), frame[0]);
});
c.on("debug_again", (e: any) => console.log("again", e.node.attrs.id, e.node.content.length, e.frame.length));
t.send(node, frame);
console.log("after", node.attrs.id, node.content.join(","));
node.tag = "message";
t.send(node, frame);
console.log("end", node.tag, node.attrs.id, node.content.length);
