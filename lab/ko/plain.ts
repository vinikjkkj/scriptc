interface Snapshot { userJid: string; n: number; tags: string[] }
interface Stored extends Snapshot { exp: number }
const s: Stored = { userJid: "a", n: 1, tags: ["a"], exp: 101 };
console.log(JSON.stringify(s), Object.keys(s).join(","));
