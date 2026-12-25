// A then handler answering `work() | undefined`: adopted when there is a promise, passed through when not.
interface Rec {
  reason: string;
  phase?: string;
}
class Host {
  private rec: Rec | null = null;
  async read(): Promise<Rec | null> {
    return this.rec;
  }
  async update(f: (c: Rec | null) => Rec | null): Promise<Rec | null> {
    await new Promise<void>((r) => setTimeout(r, 1));
    this.rec = f(this.rec);
    console.log("updated", this.rec === null ? "-" : this.rec.reason + "/" + String(this.rec.phase));
    return this.rec;
  }
}
const host = new Host();
function note(token: string): void {
  void host
    .read()
    .then((record) => (record ? host.update((c) => (c?.reason === "x" && !c.phase ? { ...c, phase: token } : c)) : undefined))
    .then((v) => console.log("then", token, v === undefined ? "undefined" : v === null ? "null" : String(v.phase)))
    .catch((error) => {
      console.log("failed", (error as Error).message);
    });
}
function quiet(flag: boolean): Promise<void> {
  return Promise.resolve(flag)
    .then((on) => (on ? new Promise<void>((r) => setTimeout(r, 2)).then(() => console.log("waited")) : undefined))
    .then(() => console.log("quiet done", flag));
}
async function main(): Promise<void> {
  note("t");
  await null;
  await host.update(() => ({ reason: "x" }));
  note("u");
  await new Promise<void>((r) => setTimeout(r, 20));
  await quiet(true);
  await quiet(false);
  console.log((await host.read())?.phase);
}
void main();
