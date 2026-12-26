// finally(cb) waits for a promise cb returns, and that promise's rejection reaches the chain, for every spelling of cb.
const log: string[] = [];
const some = Math.random() < 2;
const ok = (): Promise<void> => new Promise<void>((r) => setTimeout(r, 5)).then(() => void log.push("released"));
const bad = (): Promise<void> => Promise.reject(new Error("release failed"));
function named(): Promise<void> {
  return bad();
}
function asAny(p: Promise<void>): any {
  return p;
}
function anyOf(x: any): any {
  return x;
}
async function run(name: string, make: () => any): Promise<void> {
  try {
    const v = await make();
    log.push(name + " ful " + String(v));
  } catch (e) {
    log.push(name + " rej " + (e as Error).message);
  }
}
async function main(): Promise<void> {
  const one = (): Promise<number> => Promise.resolve(1);
  await run("concise ok", () => one().finally(() => ok()));
  await run("concise", () => one().finally(() => bad()));
  await run("block", () =>
    one().finally(() => {
      return bad();
    }),
  );
  await run("conditional", () =>
    one().finally(() => {
      if (some) return bad();
    }),
  );
  await run("ternary", () => one().finally(() => (some ? bad() : undefined)));
  await run("named", () => one().finally(named));
  await run("async", () => one().finally(async () => bad()));
  await run("rejected source", () => Promise.reject(new Error("source")).finally(() => ok()));
  const boxed: any = { then: undefined, n: 1 };
  await run("dynamic value", () => anyOf(Promise.resolve(boxed)).finally(() => ok()));
  await run("dynamic value, plain callback", () => anyOf(Promise.resolve([1, 2])).finally(() => {}));
  await run("dynamic receiver ok", () => asAny(Promise.resolve()).finally(() => ok()));
  await run("dynamic receiver", () => asAny(Promise.resolve()).finally(() => bad()));
  console.log(log.join("\n"));
}
void main();
