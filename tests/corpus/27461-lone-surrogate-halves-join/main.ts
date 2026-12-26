// A lone surrogate half built by one operation and completed by a later one is the character Node has.
const a: number[] = [0xd83c, 0xdf89];
const P = "\u{1F389}";
const hi = String.fromCharCode(a[0]!);
const lo = String.fromCharCode(a[1]!);
function show(tag: string, s: string): void {
  console.log(tag, s, s.length, s === P + "", [...s].length, s.charCodeAt(0), s.codePointAt(0));
}
show("plus", hi + lo);
let o = "";
for (const c of a) o += String.fromCharCode(c);
show("loop", o);
let q = "x".repeat(40);
q += hi; q += lo; q += "!";
console.log(q, q.length);
show("tmpl", `${hi}${lo}`);
show("nary", "" + hi + "" + lo + "");
console.log(`abc ${hi}${lo} def ${hi}`, `${lo} tail`);
show("join", [hi, lo].join(""));
const arr: string[] = [];
for (const c of a) arr.push(String.fromCharCode(c));
show("join2", arr.join(""));
console.log([hi, lo].join("-"), [hi, lo].join("-").length);
const s: string = "ab" + P + "cd";
show("index", s[2]! + s[3]!);
show("charAt", s.charAt(2) + s.charAt(3));
show("slice", s.slice(2, 3) + s.slice(3, 4));
console.log(s.slice(0, 3) + s.slice(3), s.substring(0, 3) + s.substring(3), s.substr(0, 3) + s.substr(3));
let out = "";
for (let i = 0; i < s.length; i++) out += s[i];
console.log(out, out === s, out.length);
console.log(s.split("").join(""), s.split("").join("") === s);
let esc = "";
for (let i = 0; i < s.length; i++) esc += String.fromCharCode(s.charCodeAt(i));
console.log(esc, esc === s);
console.log((lo + "x" + hi).repeat(3), (lo + "x" + hi).repeat(3).length);
console.log(lo.padStart(2, hi), hi.padEnd(2, lo));
console.log(("a|b".replace("|", hi) + lo), ("x|".replace("|", hi) + lo), (lo + "|").replace("|", hi));
console.log(P[0]! + P[1]!);
console.log("\ud83c" + "\udf89", "\ud83c\udf89");
const lit1 = "\ud83c";
const lit2 = "\udf89";
console.log(lit1 + lit2, (lit1 + lit2).length);
console.log(Buffer.from(hi).toString("hex"), Buffer.from(hi + lo).toString("hex"), Buffer.from("\uFFFD" + lo).toString("hex"), Buffer.from(hi + "\uFFFD").toString("hex"));
console.log(JSON.stringify({ t: hi + lo }), new TextEncoder().encode(lo + hi).join());
const m = new Map<string, number>([[P, 1]]);
console.log(m.get(hi + lo), m.has(o));
function utf8read(e: Uint8Array): string {
  let r = 0;
  let o = "";
  while (r < e.length) {
    const i = e[r++]!;
    if (i < 128) o += String.fromCharCode(i);
    else if (i >= 192 && i < 224) o += String.fromCharCode(((31 & i) << 6) | (63 & e[r++]!));
    else if (i >= 224 && i < 240) o += String.fromCharCode(((15 & i) << 12) | ((63 & e[r++]!) << 6) | (63 & e[r++]!));
    else if (i >= 240) {
      let c = ((7 & i) << 18) | ((63 & e[r++]!) << 12) | ((63 & e[r++]!) << 6) | (63 & e[r++]!);
      (c -= 65536), (o += String.fromCharCode(55296 + (c >> 10))), (o += String.fromCharCode(56320 + (1023 & c)));
    }
  }
  return o;
}
const text = "héllo \u{1F389} ツ \u{1F600}\u{1F468}‍\u{1F469} end";
const back = utf8read(new TextEncoder().encode(text));
console.log(back, back === text, back.length, text.length);
const lower = JSON.parse('"\\ud83c\\udf89"') as string;
console.log(lower, lower.length, JSON.parse('"\\uD83C\\uDF89"') as string);
const keyed = JSON.parse('{"\\ud83c\\udf89":2}') as Record<string, number>;
console.log(Object.keys(keyed).join(), keyed["\u{1F389}"], JSON.stringify(keyed));
const mixed = "a \u{1F389}x\u{1F600}x\u{1F680} b";
console.log(mixed.match(/./u)![0], mixed.match(/./g)!.length, mixed.match(/./g)!.join("") === mixed);
console.log(mixed.split(/x/).join("|"), mixed.split(/(x)/).join("") === mixed);
console.log(mixed.replace(/x/g, () => "-"), mixed.replace(/./g, (m: string) => m) === mixed, mixed.replace(/(.)/g, "$1") === mixed);
console.log([...mixed.matchAll(/./g)].map((m) => m[0]).join("") === mixed, /(.)(.)/.exec("\u{1F389}")!.slice(1).join(""));
