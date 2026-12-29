// A read that misses the object's own members goes on through its hidden members, its prototype chain and the
// special surfaces exactly as Node does. Every kind of receiver that can miss is read here by a computed name.
import { StringDecoder } from "node:string_decoder";

const show = (label: string, o: any, names: string[]): void => {
  const row: string[] = [];
  for (const k of names) {
    const v: any = o[k];
    row.push(k + "=" + (typeof v === "function" ? "fn" : String(v)) + (k in o ? "+" : "-"));
  }
  console.log(label + ": " + row.join(" "));
};
const names = ["own", "shared", "nothing", "hidden", "acc", "viaProto", "lastNeed", "lastTotal", "length", "0", "toString", "constructor"];

// a constructed object: defaults on the prototype, as a generated message has them
function Message(this: any, n: number) {
  this.own = n;
}
(Message as any).prototype.shared = null;
(Message as any).prototype.viaProto = "p";
const m: any = new (Message as any)(1);
show("message", m, names.slice(0, 7));
console.log(m.shared === null, m.shared == null, m.nothing === undefined, m.constructor === Message);
(Message as any).prototype.nothing = "now on the prototype";
console.log(m.nothing, "nothing" in m);
delete (Message as any).prototype.nothing;
console.log(typeof m.nothing);
m.shared = "now own";
console.log(m.shared, (Message as any).prototype.shared);

// hidden members and accessors of the object itself, over a prototype that names them too
const over: any = new (Message as any)(2);
(Message as any).prototype.hidden = "wrong: the object's own comes first";
(Message as any).prototype.acc = "wrong: the object's own comes first";
Object.defineProperty(over, "hidden", { value: "own hidden", enumerable: false });
let reads = 0;
Object.defineProperty(over, "acc", { get: () => ++reads, enumerable: true, configurable: true });
show("own hidden and accessor", over, names.slice(0, 6));
console.log(over.acc, over.acc, reads);

// a getter on the prototype runs with the object as this
const proto: any = {};
Object.defineProperty(proto, "viaProto", { get: function (this: any) { return "got " + this.own; } });
const child: any = Object.create(proto);
child.own = "c";
show("prototype getter", child, ["own", "viaProto", "nothing"]);

const bare: any = Object.create(null);
bare.own = 1;
show("null prototype", bare, ["own", "nothing", "toString", "constructor"]);

// special surfaces: the two wrappers, a decoder, and a class that is only named like one
show("string wrapper", Object("héllo"), ["own", "nothing", "length", "0", "4", "5", "toString"]);
show("number wrapper", Object(5), ["nothing", "toFixed", "length"]);
const dec: any = new StringDecoder("utf8");
dec.write(Buffer.from([0xe2, 0x82]));
show("decoder", dec, ["nothing", "lastNeed", "lastTotal", "write"]);
class Named {
  own = 1;
}
show("plain instance", new Named() as any, ["own", "nothing", "lastNeed"]);
const namedLike: any = (() => {
  class StringDecoder {
    own = 2;
  }
  return new StringDecoder();
})();
show("only named a decoder", namedLike, ["own", "nothing", "lastNeed", "lastTotal", "lastChar"]);
show("intrinsic prototype", Array.prototype as any, ["nothing", "push", "length"]);
show("object literal", { own: 3 } as any, ["own", "nothing", "toString", "constructor"]);

try {
  throw new TypeError("boom");
} catch (e) {
  const u: any = e as unknown;
  console.log(typeof u.stack, u.nothing, u.name, u.message, u.constructor === TypeError);
}
