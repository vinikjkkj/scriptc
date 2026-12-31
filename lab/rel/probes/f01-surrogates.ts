const s = JSON.parse('"\\ud83d\\ude00"') as string;
const hi = s.charAt(0), lo = s.charAt(1);
console.log(hi + lo, hi + lo === s, s.replace(/q/g, ""), s.split(/(?:)/).join(""), Buffer.from(hi + lo).toString("hex"), s.match(/./g)!.join(""));
