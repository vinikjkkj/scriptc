// Logical assignment (`||=`, `&&=`) to a boolean field or element.
interface S { mayBeOnServer: boolean; attempts: number; keys: number[] }
class C {
  private pending: S | null = null;
  private async create(): Promise<S> { return { mayBeOnServer: false, attempts: 0, keys: [1] }; }
  async run(outcome: string): Promise<boolean> {
    const set = this.pending && this.pending.keys.length > 0 ? this.pending : await this.create();
    this.pending = set;
    set.mayBeOnServer ||= outcome === "unknown";
    set.attempts += 1;
    return set.mayBeOnServer;
  }
}
const c = new C();
c.run("x").then((a) => c.run("unknown").then((b) => console.log(a, b)));
class D {
  flags: boolean[] = [false, true];
  on = false;
  step(i: number): string {
    this.flags[i] ||= i === 0;
    this.flags[1] &&= i > 0;
    this.on ||= this.flags[0] ?? false;
    this.on &&= i < 5;
    return this.flags.join() + " " + this.on;
  }
}
const d = new D();
console.log(d.step(0), d.step(1), d.step(0));
