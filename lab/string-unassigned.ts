function asAny(x: unknown): any {
  return x;
}
class Plain {
  s: string;
  constructor() {
    console.log("before");
    console.log(asAny(this).s);
    this.s = "x";
    console.log(asAny(this).s);
  }
}
new Plain();
