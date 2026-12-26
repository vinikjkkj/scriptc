// typeof over an untyped value answers one shared string per kind: every kind, the answer kept, concatenated onto and compared.
const values: any[] = [];
values.push(undefined, null, {}, []);
values.push(Buffer.from([1]), new Map<string, number>());
values.push(true, 7, "s", () => 1, 5n);
const kept: string[] = [];
for (let round = 0; round < 3; round++) {
  for (const v of values) {
    let answer: string = typeof v;
    kept.push(answer);
    answer += "!";
    answer += round;
    console.log(answer, typeof v, typeof v === "object", typeof v === "string", typeof v + "s", (typeof v).length);
  }
}
console.log(kept.join(","));
