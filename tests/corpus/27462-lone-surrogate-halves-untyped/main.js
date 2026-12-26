// The same, in untyped code: += on an untyped value, dyn arrays joined, s[i] / charAt / slice / split pieces rejoined.
function f(s, a, b) {
  let o = "";
  o += String.fromCharCode(a);
  o += String.fromCharCode(b);
  const parts = [];
  parts.push(String.fromCharCode(a));
  parts.push(String.fromCharCode(b));
  let p = "";
  for (let i = 0; i < s.length; i++) p += s[i];
  let q = "";
  for (let i = 0; i < s.length; i++) q += s.charAt(i);
  const r = s.slice(0, 3) + s.slice(3);
  const t = s.split("").join("");
  const u = s.substring(0, 3) + s.substring(3);
  return [o, o.length, o.charCodeAt(0), parts.join(""), parts.join("").length, p, p === s, q === s, r === s, t === s, u === s, `${parts[0]}${parts[1]}`, parts[0] + parts[1], String.fromCodePoint(a) + String.fromCodePoint(b)];
}
console.log(f(JSON.parse('"ab\\ud83c\\udf89cd"'), Number(process.argv.length > 99 ? 1 : 55356), 57225));
function g(v) {
  const m = v.s.match(/./g);
  console.log(v.s.split(/x/).join("|"), v.s.replace(/./g, (c) => c), v.s.replace(/x/g, () => "-"));
  console.log(m.length, m.join(""), m.join("").length, m.join("-").length, v.s.replace(/(.)/g, "$1"), v.s.replace(/(x)/g, "[$1$&]"));
}
g(JSON.parse('{"s":"a \\ud83c\\udf89x\\ud83d\\ude00 b"}'));
