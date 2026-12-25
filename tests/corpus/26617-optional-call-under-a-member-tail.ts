// `await undo?.().catch(h)`: the whole tail short-circuits when the guarded call's callee is undefined; arguments are not evaluated.
function pick(on: boolean): (() => Promise<void>) | undefined {
  if (!on) return undefined;
  return async () => {
    throw new Error("boom");
  };
}
function text(on: boolean): ((n: number) => string) | null {
  return on ? (n) => " v" + n : null;
}
function arg(): number {
  console.log("arg evaluated");
  return 7;
}
async function main(): Promise<void> {
  for (const on of [false, true]) {
    const undo = pick(on);
    await undo?.().catch((e) => console.log("caught", String(on), (e as Error).message));
    await undo?.().catch((e) => console.log("again", (e as Error).message)).finally(() => console.log("finally"));
    const f = text(on);
    console.log(f?.(arg()).trim(), f?.(1).length);
    console.log("end", on);
  }
}
void main();
