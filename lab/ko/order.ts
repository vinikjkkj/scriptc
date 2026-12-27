interface Snapshot { userJid: string; n: number }
interface Stored extends Snapshot { exp: number }
const raw: any = JSON.parse('{"userJid":"c","n":7,"exp":9}');
const cast: Stored = raw;
const s: Stored = { userJid: "a", n: 1, exp: 101 };
console.log(cast.n, JSON.stringify(s), Object.keys(s).join(","));
const u: any = s;
console.log(JSON.stringify(u), JSON.stringify(s));
