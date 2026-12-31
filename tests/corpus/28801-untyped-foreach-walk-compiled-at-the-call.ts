// forEach with a function written at the call, on untyped receivers: a plain
// array takes the compiled walk, everything else the generic call.
function json(text: string): any {
  return JSON.parse(text);
}
const a: any = json("[1,2,3,4]");

a.forEach((v: any, i: any, all: any) => console.log("three", v, i, all === a, all.length));
a.forEach(() => console.log("none"));
let sum = 0;
a.forEach((v: any) => (sum += v));
console.log("sum", sum);
console.log(a.forEach((v: any) => v));

// append, delete, a hole and a replacement during the walk
let b: any = json("[1,2,3]");
b.forEach((v: any, i: any) => {
  console.log("append", v, i);
  if (b.length < 6) b.push(v * 10);
});
console.log(b.join(","));
b = json("[1,2,3]");
b.forEach((v: any) => {
  console.log("pop", v);
  if (v === 1) b.pop();
});
b = json("[1,2,3,4]");
b.forEach((v: any, i: any) => {
  console.log("hole", v, i);
  if (i === 0) {
    delete b[1];
    b[3] = "x";
  }
});

// a throw stops the walk
try {
  a.forEach((v: any) => {
    console.log("before", v);
    if (v === 2) throw new Error("stop at " + v);
  });
} catch (e) {
  console.log((e as Error).message);
}

// thisArg
const self: any = json('{"name":"self"}');
a.forEach(function (this: any, v: any) {
  console.log("this", this.name, v);
}, self);

// the callback keeps what it is given
const kept: any[] = [];
let stored: any;
a.forEach((v: any, i: any, all: any) => {
  kept.push(v);
  kept.push(i);
  stored = all;
});
console.log(kept.join(","), stored === a);
const later: Array<() => void> = [];
a.forEach((v: any) => later.push(() => console.log("later", v)));
for (const f of later) f();

// nested
a.forEach((v: any) => {
  a.forEach((w: any) => {
    if (v === w) console.log("same", v, w);
  });
});

// receivers that are not a plain array
const own: any = json('{"items":[1,2]}');
own.forEach = (f: any) => {
  console.log("own member");
  f(7);
};
own.forEach((v: any) => console.log("got", v));
const expando: any = json("[1,2]");
expando.label = "L";
expando.forEach((v: any) => console.log("expando", v, expando.label));
const px: any = new Proxy(json("[5,6]"), {
  get(t: any, k: any) {
    if (k === "forEach") console.log("proxy read forEach");
    return t[k];
  },
});
px.forEach((v: any) => console.log("proxy", v));
const bytes: any = new Uint8Array([9, 8]);
bytes.forEach((v: any, i: any) => console.log("typed", v, i));
const map: any = new Map([["k", 1]]);
map.forEach((v: any, k: any) => console.log("map", k, v));
const like: any = json('{"length":2,"0":"a","1":"b"}');
try {
  like.forEach((v: any) => console.log(v));
} catch (e) {
  console.log((e as Error).constructor.name, (e as Error).message);
}
const nothing: any = json("null");
try {
  nothing.forEach((v: any) => console.log(v));
} catch (e) {
  console.log((e as Error).constructor.name);
}
const typed: number[] = [1, 2, 3];
const view: any = typed;
view.forEach((v: any) => {
  typed[2] = 30;
  console.log("view", v);
});
