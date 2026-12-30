// Two callbacks stored on the object they capture: the object dies with its last outside reference.
class Cmd {
  resolve: any;
  reject: any;
  value = 0;
  name: string;
  constructor(name: string) {
    this.name = name;
    this.resolve = (v: number) => {
      this.value = v;
      return this.name + ":" + this.value;
    };
    this.reject = (e: string) => this.name + " rejected " + e;
  }
}
let out = "";
for (let i = 0; i < 3000; i++) {
  const c = new Cmd("c" + i);
  const r = c.resolve(i);
  if (i % 700 === 0) out += r + ";" + c.reject("no") + ";";
}
console.log(out);
