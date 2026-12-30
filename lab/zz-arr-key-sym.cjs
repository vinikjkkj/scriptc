// The same with a program that reads symbol-keyed properties: the key is held in a hidden local and tested for a symbol first.
// A constructor-written field whose only use is a key of an untyped array is kept in a narrow slot. A value that is no number must still read back and index as in Node.
class Keys {
  constructor(a, b, c, d, e) {
    this.first = a;
    this.second = b;
    this.third = c;
    this.fourth = d;
    this.fifth = e;
  }
}

const arr = [];
arr.push(10);
arr.push(20);
arr.push(30);

function show(label, k) {
  console.log(label, arr[k.first], arr[k.second], arr[k.third], arr[k.fourth], arr[k.fifth]);
  console.log(label, k.first, k.second, k.third, k.fourth, k.fifth);
  console.log(label, typeof k.first, typeof k.second, typeof k.third, typeof k.fourth, typeof k.fifth);
}

show("module", new Keys("length", "x", 1, "0", 2));
show("swapped", new Keys(2, "length", "x", 9, "1"));
show("odd", new Keys(1.5, -1, "01", undefined, null));
show("kinds", new Keys(true, "", " 1", "4294967295", 0));

function local() {
  const items = [];
  items.push("a");
  items.push("b");
  const k = new Keys("length", "x", "1", 0, "length");
  console.log("local", items[k.first], items[k.second], items[k.third], items[k.fourth], items[k.fifth]);
  items.push("c");
  console.log("local", items[k.first], items[k.fifth], k.first === "length", k.fourth === 0);
}
local();

const mark = Symbol("mark");
const bag = JSON.parse("{}");
bag[mark] = "held";
console.log("symbol", bag[mark], arr[mark]);
show("symbols", new Keys(mark, Symbol.iterator === mark, "length", 1, mark));
