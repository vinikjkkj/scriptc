// One callback calls the other, and drops the last outside reference to their owner while it runs.
class Cmd {
  resolve: any;
  reject: any;
  log = "";
  name: string;
  constructor(name: string, holder: Cmd[]) {
    this.name = name;
    this.reject = (why: string) => {
      this.log += "rejected " + why + " ";
      return this.log + this.name;
    };
    this.resolve = (v: number) => {
      holder.length = 0;
      const r = this.reject("from resolve " + v);
      return r + " resolved " + this.name;
    };
  }
}
let out = "";
for (let i = 0; i < 1200; i++) {
  const holder: Cmd[] = [];
  holder.push(new Cmd("c" + i, holder));
  const r = holder[0]!.resolve(i);
  if (i % 400 === 0) out += r + ";";
}
console.log(out);
