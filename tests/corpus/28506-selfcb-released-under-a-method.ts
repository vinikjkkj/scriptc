// The last outside reference goes while a method of the owner runs: the method still reads its fields.
class Cmd {
  resolve: any;
  value = 0;
  name: string;
  constructor(name: string) {
    this.name = name;
    this.resolve = (v: number) => this.name + "=" + v;
  }
  run(holder: Cmd[]): string {
    holder.length = 0;
    this.value += 5;
    const other = new Cmd("other" + this.value);
    return this.resolve(this.value) + " " + other.resolve(1) + " " + this.name;
  }
}
let current: Cmd | null = null;
function drop(): string {
  const c = current!;
  current = null;
  return c.resolve(9);
}
let out = "";
for (let i = 0; i < 1200; i++) {
  const holder: Cmd[] = [new Cmd("c" + i)];
  const r = holder[0]!.run(holder);
  current = new Cmd("d" + i);
  const d = drop();
  if (i % 400 === 0) out += r + "|" + d + ";";
}
console.log(out);
