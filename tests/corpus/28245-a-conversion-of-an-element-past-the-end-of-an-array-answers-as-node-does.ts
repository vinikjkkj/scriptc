// An element read past the end is undefined, and each conversion has its own answer for it.
function parse(version: string): string {
  const parts = version.split(".");
  const at = (i: number): number | undefined => {
    const n = Number(parts[i]);
    return Number.isFinite(n) ? n : undefined;
  };
  return [at(0) ?? 2, at(1) ?? 0, at(2) ?? 0, at(3) ?? -1].join(",");
}
console.log(parse("2.24.7"));
console.log(parse("2.24.7.81"));
console.log(parse("9"));

class Holder {
  words: string[] = ["10", "x"];
  counts: number[] = [4, 0];
  show(i: number): string {
    return [
      Number(this.words[i]),
      String(this.words[i]),
      Boolean(this.words[i]),
      parseInt(this.words[i]),
      parseInt(this.words[i], 36),
      parseFloat(this.words[i]),
      Number(this.counts[i]),
      String(this.counts[i]),
      Boolean(this.counts[i]),
    ].join(" ");
  }
}
const holder = new Holder();
for (const i of [0, 1, 2, -1, 1.5]) console.log(i, holder.show(i));

const list = ["7", ""];
const nums = [3];
const none: string[] = [];
let at = 5;
console.log(Number(list[0]), Number(list[1]), Number(list[at]), Number(list[-1]));
console.log(Boolean(list[0]), Boolean(list[1]), Boolean(list[at]));
console.log(parseInt(list[at], 10), parseFloat(list[at]), String(list[at]));
console.log(Number.parseInt(list[at], 10), Number.parseFloat(list[at]), Number.parseInt(list[0], 10), Number.parseInt(list[at], 36));
console.log(Number(nums[0]), Number(nums[at]), Number(none[0]), Boolean(none[0]), String(none[0]));
const pick = (): string[] => list;
console.log(Number(pick()[at]), Number(pick()[0]), parseInt(pick()[at], 36));
let next = 0;
console.log(Number(list[next++]), Number(list[next++]), Number(list[next++]), next);
