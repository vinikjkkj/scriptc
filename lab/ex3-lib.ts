export const a = [];
export function fill(): void {
  a.push({ v: 1 });
}
fill();
console.log(a.length);
