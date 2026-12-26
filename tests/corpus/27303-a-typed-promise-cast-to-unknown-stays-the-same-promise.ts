// A Promise<T> cast to Promise<unknown> is the same object: identity, reaction order and the value on both sides.
interface Meta { readonly id: string; readonly keys: readonly string[] }

const made: Meta[] = [{ id: "u0", keys: ["a", "b"] }, { id: "u1", keys: [] }];
const box = new Map<string, Promise<unknown>>();
const later = <T>(v: T): Promise<T> => new Promise<T>((r) => setTimeout(() => r(v), 1));

async function pending(): Promise<void> {
  const p = later<readonly Meta[]>(made);
  box.set("k", p);
  const u = box.get("k")! as Promise<unknown>;
  const back = box.get("k")! as Promise<readonly Meta[]>;
  const w: Promise<unknown> = p;
  console.log("pending identity", u === w);
  const a = await u;
  const b = await u;
  console.log("pending unknown", a === b, JSON.stringify(a));
  const t = await back;
  console.log("pending typed", t === made, t[0] === made[0], JSON.stringify(t));
}

async function settled(): Promise<void> {
  const p = Promise.resolve<readonly Meta[]>(made);
  console.log("settled first", (await p).length);
  box.set("s", p);
  const u = box.get("s")! as Promise<unknown>;
  const w: Promise<unknown> = p;
  console.log("settled identity", u === w);
  console.log("settled unknown", (await u) === (await u), JSON.stringify(await u));
  console.log("settled typed", (await p) === made);
}

async function scalars(): Promise<void> {
  const n = later(41);
  const s = later("text");
  const f = later(false);
  box.set("n", n);
  box.set("s2", s);
  box.set("f", f);
  console.log("scalar unknown", await box.get("n"), await box.get("s2"), await box.get("f"));
  console.log("scalar typed", (await (box.get("n")! as Promise<number>)) + 1, await (box.get("s2")! as Promise<string>), await f);
}

async function rejected(): Promise<void> {
  const p: Promise<readonly Meta[]> = new Promise((_, no) => setTimeout(() => no(new Error("broken")), 1));
  box.set("r", p);
  const u = box.get("r")! as Promise<unknown>;
  try { await u; } catch (e) { console.log("rejected unknown", (e as Error).message); }
  try { await (box.get("r")! as Promise<readonly Meta[]>); } catch (e) { console.log("rejected typed", (e as Error).message); }
}

async function optional(): Promise<void> {
  const some = later<Meta | undefined>(made[0]);
  const none = later<Meta | undefined>(undefined);
  box.set("o1", some);
  box.set("o0", none);
  console.log("optional unknown", JSON.stringify(await box.get("o1")), await box.get("o0"));
  const a = await (box.get("o1")! as Promise<Meta | undefined>);
  const b = await (box.get("o0")! as Promise<Meta | undefined>);
  console.log("optional typed", a === made[0], b);
}

async function twice(): Promise<void> {
  const p = later<readonly Meta[]>(made);
  const one: Promise<unknown> = p;
  const two: Promise<unknown> = p;
  console.log("twice identity", one === two);
  console.log("twice value", (await one) === (await two));
}

async function otherType(): Promise<void> {
  interface Narrow { readonly id: string }
  const p = later<Meta>(made[1]!);
  box.set("x", p);
  const n = await (box.get("x")! as Promise<Narrow>);
  console.log("other type", n.id);
}

async function combinators(): Promise<void> {
  const p = later<readonly Meta[]>(made);
  const q = later(7);
  const pu: Promise<unknown> = p;
  const qu: Promise<unknown> = q;
  const all = await Promise.all([pu, qu]);
  console.log("all", JSON.stringify(all));
  const u: Promise<unknown> = p;
  const won = await Promise.race([u]);
  console.log("race", JSON.stringify(won));
  const st = await Promise.allSettled([pu]);
  console.log("settledAll", JSON.stringify(st));
  const adopted = await (async (): Promise<unknown> => pu)();
  console.log("adopted", JSON.stringify(adopted));
  const chained = await later(0).then(() => pu);
  const wrapped = await Promise.resolve(pu);
  console.log("thenable", JSON.stringify(chained), chained === wrapped);
  const list: Promise<unknown>[] = [pu, qu, u];
  console.log("listed", list[0] === u, list[0] === list[2], JSON.stringify(await list[0]), await list[1]);
}

async function order(): Promise<void> {
  const log: string[] = [];
  const p = later("v");
  p.then(() => log.push("typed1"));
  const u: Promise<unknown> = p;
  u.then((x) => log.push("unknown1 " + String(x)));
  p.then((x) => log.push("typed2 " + x));
  u.finally(() => log.push("finally"));
  u.then(() => log.push("unknown2"));
  await later(0);
  await later(0);
  console.log("order", log.join(", "));
}

class Dedup {
  readonly inFlight = new Map<string, Promise<unknown>>();
  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) return existing as Promise<T>;
    const created = Promise.resolve().then(() => task()).finally(() => { if (this.inFlight.get(key) === created) this.inFlight.delete(key); });
    this.inFlight.set(key, created);
    return created;
  }
}

async function dedup(): Promise<void> {
  const d = new Dedup();
  let runs = 0;
  const task = async (): Promise<readonly Meta[]> => { runs++; return made; };
  const a = d.run("k", task);
  const b = d.run("k", task);
  const [x, y] = await Promise.all([a, b]);
  console.log("dedup", a === b, x === y, x === made, x.length, runs, d.inFlight.size);
  await d.run("k", task);
  console.log("dedup again", runs, d.inFlight.size);
}

async function lifetimes(): Promise<void> {
  // cast and never read, settled and pending at the cast
  const early: Promise<unknown> = Promise.resolve<readonly Meta[]>(made);
  const late: Promise<unknown> = later<Meta>(made[0]!);
  box.set("early", early);
  box.set("late", late);
  // read typed only, after an unknown read
  const p = later<Meta>({ id: "fresh", keys: ["k"] });
  const u: Promise<unknown> = p;
  console.log("first unknown", JSON.stringify(await u));
  console.log("then typed", (await p).id, (await p).keys.length);
  // dropped while pending: one that never settles, one that settles after its last name is gone
  for (let i = 0; i < 3; i++) {
    const never: Promise<unknown> = new Promise<Meta>(() => {});
    box.set("never", never);
    const gone: Promise<unknown> = later<Meta>({ id: "gone" + i, keys: [] });
    box.set("gone", gone);
    box.delete("never");
    box.delete("gone");
  }
  box.delete("early");
  await later(0);
  box.delete("late");
  await later(0);
  console.log("lifetimes done", box.has("never"), box.has("gone"));
}

async function main(): Promise<void> {
  await lifetimes();
  await pending();
  await settled();
  await scalars();
  await rejected();
  await optional();
  await twice();
  await otherType();
  await combinators();
  await order();
  await dedup();
}
void main();
