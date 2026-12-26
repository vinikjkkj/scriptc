/* eslint-disable @typescript-eslint/no-explicit-any -- untyped holders on purpose */
// A dyn value the runtime keeps in its own box is a collector edge: a cycle through it is freed (the RC audit counts).
import { EventEmitter } from "node:events";

const revocable = (i: number): void => {
  const target: any = { id: i };
  const r: any = Proxy.revocable(target, {});
  target.revoke = r.revoke;
  if (i === 0) console.log("revocable", r.proxy.id);
};

const listeners = (i: number): void => {
  const e: any = new EventEmitter();
  e.on("x", (): any => e);
  e.prependListener("y", (): any => e);
  e.once("z", (): any => e);
  if (i === 0) console.log("listeners", e.listeners("z").length, e.rawListeners("z").length);
};

const intrinsic = (i: number): void => {
  const o: any = { id: i };
  o.show = o.toString;
  o.has = o.hasOwnProperty;
  if (i === 0) console.log("intrinsic", typeof o.show, typeof o.has);
};

for (let i = 0; i < 40; i++) {
  revocable(i);
  listeners(i);
  intrinsic(i);
}
console.log("done");
