// A keyed read of an own data member answers at once for an ordinary object. Every receiver that is not one must still take the whole read.

const show = (label, ...values) => console.log(label, ...values.map((v) => (v === undefined ? "undefined" : String(v))));

const small = JSON.parse('{"a":1,"b":"two","c":null,"d":false,"e":0,"f":""}');
for (let round = 0; round < 3; round++) show("small", small.a, small.b, small.c, small.d, small.e, small.f, small.missing);

const wide = {};
for (let i = 0; i < 60; i++) wide["option" + i] = i * 3;
for (let round = 0; round < 3; round++) show("wide", wide.option0, wide.option7, wide.option33, wide.option59, wide.option60);

class Settings {
  constructor() {
    this.strict = true;
    this.size = 4;
  }
  get doubled() {
    return this.size * 2;
  }
}
const settings = new Settings();
class Config {
  constructor() {
    this.host = "h";
  }
}
for (let round = 0; round < 3; round++) show("class", settings.strict, settings.size, settings.doubled, settings.constructor.name, new Config().host, new Config().nope);



const bare = Object.create(null);
bare.k = 5;
show("null proto", bare.k, bare.toString);

const parent = { inherited: "up", both: "parent" };
const child = Object.create(parent);
child.both = "child";
show("chain", child.inherited, child.both, child.hasOwnProperty("both"));

let hits = 0;
const lazy = {
  plain: 1,
  get counted() {
    return ++hits;
  },
};
show("accessor", lazy.plain, lazy.counted, lazy.counted, hits);
Object.defineProperty(lazy, "secret", { value: 42, enumerable: false });
show("hidden", lazy.secret, Object.keys(lazy).length);
