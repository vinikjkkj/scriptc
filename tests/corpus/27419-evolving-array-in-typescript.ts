// `const out = []` filled by push in TypeScript: the element type is the one the pushes give it.
function chunks(hex: string): string {
  const groups = [];
  for (let i = 0; i < 4; i++) {
    groups.push(hex.slice(i, i + 1));
  }
  return groups.join(":");
}
function pairs(parts: string[]): string[] {
  const output = [];
  let i;
  for (i = 0; i < parts.length; i += 2) {
    output.push(`${parts[i]}${parts[i + 1]}`);
  }
  return output;
}
function flags(n: number): number {
  const seen = [];
  for (let i = 0; i < n; i++) seen.push(i % 2 === 0);
  return seen.filter((x) => x).length;
}
console.log(chunks("abcd"), pairs(["a", "b", "c", "d"]).join(), pairs([]).length, flags(5));
