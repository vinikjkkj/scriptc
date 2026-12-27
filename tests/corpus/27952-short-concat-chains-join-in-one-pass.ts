// Chains of three or more parts around the interning band: the text is what the pairwise fold gave, whatever owns the operands.
function key(user: string, server: string, device: number): string {
  return `${user}|${server}|${device}`;
}

const map = new Map<string, number>();
for (let i = 0; i < 2000; i++) map.set(key("55119999" + String(i % 40), "s.whatsapp.net", i % 3), i);
let found = 0;
for (let i = 0; i < 40; i++) for (let d = 0; d < 3; d++) found += map.get(key("55119999" + String(i), "s.whatsapp.net", d)) ?? 0;
console.log("map", map.size, found);

let acc = "";
for (let i = 0; i < 3000; i++) acc += String(i % 10) + ":" + String(i % 7);
console.log("append", acc.length, acc.slice(0, 24), acc.slice(-12));

let led = "";
for (let i = 0; i < 300; i++) led = led + "a" + String(i % 10);
console.log("leading", led.length, led.slice(-10));

let twice = "0123456789";
for (let i = 0; i < 4; i++) twice = twice + twice + "!";
console.log("self", twice.length, twice.slice(0, 30), twice.slice(-30));

const hi = "\ud83d";
const lo = "\ude00";
const none = "";
const pair = hi + none + lo;
console.log("halves", pair.length, pair, pair === "\u{1f600}");
const long = `0123456789abcdef${hi}${lo}${none}tail`;
console.log("inside", long.length, long.codePointAt(16), long);
const open = "0123456789abcdef" + none + hi;
console.log("open", open.length, open.charCodeAt(16), (open + lo + "z").length);

const accented = `${"ção-ção-ção"}|${"ñandú"}|${"€€€€"}`;
console.log("units", accented.length, accented.indexOf("€"), accented.charAt(12));
const more = accented + "-" + accented + "-" + "x";
console.log("units2", more.length, more.lastIndexOf("€"), more.slice(-8));

const only = none + "the only part that has any bytes at all" + none;
console.log("only", only.length, only);
console.log("empty", JSON.stringify(none + none + none));
