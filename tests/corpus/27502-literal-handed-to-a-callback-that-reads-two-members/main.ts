// An object literal with method members handed straight to a callback that is a
// value: the callback reads one data member on most calls, calls a method on
// some and passes the whole object on in others.
interface Field {
  type: string;
  length: number;
  name: string;
  table: string;
  text: () => string;
  buffer: () => string | null;
}
type Next = () => unknown;
type Cast = (field: Field, next: Next) => unknown;
interface Options {
  typeCast?: Cast;
}

import { row } from "./lib.js";

const trace: string[] = [];
let seen: unknown = null;

function wrap(tag: string, options: Options): Options {
  const user = options.typeCast;
  return {
    typeCast: function (field, next) {
      if (field.type === "BLOB") {
        const buf = field.buffer();
        return buf === null ? tag + ":null" : tag + ":blob:" + String(buf);
      }
      if (field.type === "DOUBLE") {
        return tag + ":" + field.name + ":" + String(field.length);
      }
      if (typeof user === "function") {
        return user(field, next);
      }
      return next();
    },
  };
}

const plain: any = wrap("a", {});
const user: any = wrap("b", {
  typeCast: function (field, next) {
    const same = (seen as any) === (field as any);
    seen = field;
    return Object.keys(field as any).join(",") + " " + field.text() + " " + String(next()) + " " + String(same);
  },
});

console.log(JSON.stringify(row(trace, plain.typeCast, ["TINY", "BLOB", "BLOB", "DOUBLE"])));
console.log(JSON.stringify(row(trace, user.typeCast, ["TINY", "TINY", "BLOB"])));
console.log(JSON.stringify(row(trace, plain.typeCast, ["TINY", "DOUBLE"])));
// The same site with a callback that is not the typed one, and with no function.
console.log(JSON.stringify(row(trace, (f: any, n: any) => f.buffer() + " " + f.table + " " + n(), ["x", "y"])));
function attempt(cast: any, types: any[]): void {
  try {
    console.log(JSON.stringify(row(trace, cast, types)));
  } catch (e) {
    console.log((e as Error).constructor.name, (e as Error).message === "no table" ? "no table" : "not callable");
  }
}
attempt(plain.typeCast, ["a", "a", "a", "a", "a", "a", "a", "a", "a", "a"]);
attempt(null, ["a"]);
console.log(trace.length, trace.slice(-5).join("; "));

// Callbacks the second body must not take, or must take whole, at the same site.
function run(label: string, cast: Cast): void {
  const boxed: any = { cast: cast };
  try {
    console.log(label, JSON.stringify(row(trace, boxed.cast, ["TINY", "BLOB"])));
  } catch (e) {
    console.log(label, "threw", (e as Error).message);
  }
}

run("reassigned", (field, next) => {
  if (field.length > 0) field = { ...field, type: "X" };
  return field.type + String(next());
});
run("inner", (field, next) => {
  const get = () => field.type;
  return get() + String(next());
});
run("destructured", ({ type, length }, next) => type + String(length) + String(next()));
run("this", function (this: unknown, field, next) {
  return field.type + (this === undefined ? " undefined " : " bound ") + String(next());
});
run("arguments", function (field, next) {
  return field.type + String(arguments.length) + String(next());
});
run("thrower", (field) => {
  if (field.type === "TINY") throw new Error("before the hand-over of " + field.name);
  return field.type;
});
run("next throws", (field, next) => {
  if (field.type === "BLOB") return String(field.text());
  next();
  throw new Error("after next " + field.type);
});

let depth = 0;
const deeper: any = wrap("r", {
  typeCast: (field, next) => {
    if (depth < 3) {
      depth++;
      return JSON.stringify(row(trace, deeper.typeCast, ["TINY"]));
    }
    return String(field.length) + String(next());
  },
});
console.log(JSON.stringify(row(trace, deeper.typeCast, ["INT", "DOUBLE"])));
const other: any = wrap("c", {});
console.log(JSON.stringify(row(trace, other.typeCast, ["DOUBLE", "BLOB", "TINY"])));
console.log(trace.length);
