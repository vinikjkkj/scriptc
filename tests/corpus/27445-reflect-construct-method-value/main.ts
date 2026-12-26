/* eslint-disable @typescript-eslint/no-explicit-any */
// A method kept as a value in a program that also calls Reflect.construct (some package beside ws): the program builds,
// Reflect.construct over the method names it by its source text, and `new` names the expression, both as Node does.
import { S } from "./m.mjs";

function report(label: string, run: () => void): void {
  try {
    run();
    console.log(label, "ok");
  } catch (error) {
    console.log(label, error instanceof TypeError, JSON.stringify((error as Error).message));
  }
}

const s = new S();
const methods: [string, unknown][] = [
  ["method", s.values()[0]],
  ["async", s.values()[1]],
];
for (const [name, method] of methods) {
  report(name + " target", () => Reflect.construct(method as any, []));
  report(name + " new", () => new (method as any)());
}
