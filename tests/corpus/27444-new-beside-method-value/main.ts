// A method put in a queue as a value, in a program that also has a checked-dynamic `new` written in TypeScript (ws's
// sender beside a driver that constructs through an untyped value): the program builds, and `new` over the method
// value throws as Node does.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Sender } from "./sender.mjs";

class Point {
  x: number;
  constructor(x: number) {
    this.x = x;
  }
}

function hide(value: unknown): unknown {
  return value;
}

const sender = new Sender();
sender.send(3);
sender.send(4);
sender.flush();
console.log(sender.sent);
const made = new (hide(Point) as any)(7);
console.log(made.x);
sender.send(1);
const method = sender.method() as any;
try {
  new method();
} catch (error) {
  console.log(error instanceof TypeError, String(error));
}
