// How many microtask turns each promise reaction takes, counted by a competing then() chain, and the order two chains
// interleave in: then, catch and finally adopting a returned promise, race, a resolve function handed a promise, and the
// same on a checked-dynamic receiver.
const spin = (log: string[]): { stop: () => void; n: () => number } => {
  let n = 0;
  let on = true;
  const step = (): void => {
    n++;
    log.push("");
    if (on && n < 40) void Promise.resolve().then(step);
  };
  void Promise.resolve().then(step);
  return { stop: () => { on = false; }, n: () => n };
};
async function T(name: string, make: () => any): Promise<void> {
  const s = spin([]);
  try {
    await make();
    console.log(name, s.n());
  } catch (e) {
    console.log(name, s.n(), "rejected", (e as Error).message);
  }
  s.stop();
  await new Promise<void>((r) => setTimeout(r, 1));
}
const R = (): Promise<void> => Promise.resolve();
const J = (): Promise<void> => Promise.reject(new Error("no"));
const later = (): Promise<void> => new Promise<void>((r) => void R().then(() => {}).then(() => r()));
async function af(): Promise<number> {
  return 1;
}
class MyP extends Error {}
function asAny(x: any): any {
  return x;
}
async function main(): Promise<void> {
  let calls = 0;
  await T("x then value", () => R().then(() => 1));
  await T("x finally sync", () => R().finally(() => {}));
  await T("x catch sync", () => J().catch(() => {}));
  await T("x then rej pass", () => J().then(() => 1));
  await T("x await rejected", () => J());
  await T("x catch async", () => J().catch(async () => {}));
  await T("x then async", () => R().then(async () => {}));
  await T("catch async cb", () => J().catch(async () => {}));
  await T("catch async cb await", () => J().catch(async () => { await R(); }));
  await T("catch async throws", () => J().catch(async (e: unknown) => { throw new MyP("again"); }));
  await T("finally async", () => R().finally(async () => {}));
  await T("finally async await", () => R().finally(async () => { await R(); }));
  await T("finally pending cbresult", () => R().finally(() => later()));
  await T("finally cb rejects", () => R().finally(() => J()));
  await T("finally cb throws", () => R().finally(() => { calls++; throw new Error("cb"); }));
  console.log("calls", calls);
  await T("finally rejected cb throws", () => J().finally(() => { calls++; throw new Error("cb2"); }));
  console.log("calls", calls);
  await T("finally rejected async", () => J().finally(async () => {}));
  await T("then cb rejects", () => R().then(() => J()));
  await T("then async throws", () => R().then(async () => { throw new Error("x"); }));
  await T("then pending cbresult", () => R().then(() => later()));
  await T("then union promise", () => R().then(() => (calls > 0 ? later() : undefined)));
  await T("then union value", () => R().then(() => (calls < 0 ? later() : undefined)));
  await T("finally union", () => R().finally(() => (calls > 0 ? later() : undefined)));
  await T("then2 rej async", () => J().then(async () => {}, async () => {}));
  await T("then2 ok async", () => R().then(async () => {}, async () => {}));
  await T("race rejected", () => Promise.race([J(), later()]));
  await T("race settled num", () => Promise.race([af(), af()]));
  await T("dyn then value", () => asAny(R()).then(() => 1));
  await T("dyn then promise", () => asAny(R()).then(() => R()));
  await T("dyn then pending", () => asAny(R()).then(() => later()));
  await T("dyn then async", () => asAny(R()).then(async () => 1));
  await T("dyn catch async", () => asAny(J()).catch(async () => 1));
  await T("dyn finally sync", () => asAny(R()).finally(() => {}));
  await T("dyn finally async", () => asAny(R()).finally(async () => {}));
  await T("dyn finally pending", () => asAny(R()).finally(() => later()));
  await T("dyn finally rejects", () => asAny(R()).finally(() => J()));
  await T("dyn finally on rejected", () => asAny(J()).finally(() => {}));
  await T("dyn cb returns any promise", () => R().then(() => asAny(R())));
  const wrap = (f: () => Promise<unknown>): Promise<unknown> => f();
  await T("crossing fn", () => wrap(R));
  await T("crossing fn pending", () => wrap(later));
  await T("crossing fn af", () => wrap(af));
  await T("previous chain", async () => {
    let prev: Promise<void> = R();
    for (let i = 0; i < 3; i++) prev = prev.then(async () => {}).finally(() => {});
    await prev;
  });
}

const order: string[] = [];
function chain(tag: string, n: number): void {
  let p: Promise<void> = Promise.resolve();
  for (let i = 1; i <= n; i++) p = p.then(() => void order.push(tag + i));
}
async function e(): Promise<void> {}
async function loop(): Promise<void> {
  for (let i = 1; i <= 4; i++) {
    await Promise.resolve().then(() => e());
    order.push("then-call" + i);
  }
}
async function fin(): Promise<void> {
  for (let i = 1; i <= 4; i++) {
    await e().finally(() => void order.push("cb" + i));
    order.push("after-finally" + i);
  }
}
async function rz(): Promise<void> {
  await new Promise<number>((r) => r(Promise.resolve(1)));
  order.push("resolved-with-promise");
}
function crossing(p: Promise<unknown>): Promise<unknown> {
  return p;
}
async function interleaved(): Promise<void> {
  chain("t", 14);
  await Promise.all([loop(), fin(), rz()]);
  await Promise.resolve();
  console.log(order.join(" "));
  order.length = 0;
  chain("u", 10);
  let prev: Promise<unknown> = Promise.resolve();
  for (let i = 0; i < 3; i++) prev = prev.then(async () => 1).finally(() => void order.push("release" + i));
  await prev;
  order.push("done");
  await crossing(e());
  order.push("crossed");
  await new Promise<void>((r) => setTimeout(r, 1));
  console.log(order.join(" "));
}

async function all(): Promise<void> {
  await main();
  await interleaved();
}
void all();
