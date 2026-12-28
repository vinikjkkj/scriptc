// A string that a Map and an object are asked about keeps a cached hash; appending to it afterwards must still change the
// bytes, the hash and every answer, and the order a Map iterates in must stay the order of insertion.
const seen = new Map<string, number>();
const bag: Record<string, number> = {};
for (let k = 0; k < 4000; k++) {
  seen.set(`5511${k}:${k % 7}@s.whatsapp.net`, k);
  bag[`user-${k}@lid`] = k;
}
let hits = 0;
let len = 0;
let s = "";
for (let i = 0; i < 200000; i++) {
  s += String.fromCharCode(97 + (i % 26));
  if (seen.has(s)) hits++;
  if (bag[s] !== undefined) hits++;
  if (i % 40 === 0) seen.set(s, i);
  if (s.length >= 600) {
    len += s.length;
    s = "";
  }
}
console.log(hits, len, seen.size, s.length);
let probe = "";
for (let i = 0; i < 200; i++) {
  probe = probe + "k";
  seen.set(probe, i);
  const grown = probe + "!";
  if (seen.has(grown)) hits++;
  if (!seen.has(probe)) console.log("lost", i);
}
console.log(hits, seen.size, seen.get("kkkk"), seen.get("kkkk!"));
for (let k = 0; k < 4000; k += 3) seen.delete(`5511${k}:${k % 7}@s.whatsapp.net`);
for (let k = 0; k < 4000; k += 6) seen.set(`5511${k}:${k % 7}@s.whatsapp.net`, -k);
let n = 0;
let digest = 0;
for (const [key, value] of seen) {
  digest = (digest * 31 + key.length * 7 + value) % 1000003;
  n++;
}
const keys = Array.from(seen.keys());
console.log(n, digest, keys[0], keys[1], keys[keys.length - 1]);
const names = Object.keys(bag);
console.log(names.length, names[0], names[3999]);
