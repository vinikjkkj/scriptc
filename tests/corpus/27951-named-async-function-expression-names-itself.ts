// A named async function expression or generator naming itself, before and after it has suspended.
function run(): Promise<number> {
  const walk = async function step(i: number): Promise<number> {
    await null;
    const held = step;
    await null;
    return i >= 3 ? i + (held === step ? 0 : 100) : step(i + 1);
  };
  return walk(0);
}
function gen(): number[] {
  const g = function* again(i: number): Generator<number, void, undefined> {
    if (i < 3) {
      yield i;
      yield* again(i + 1);
    }
  };
  return [...g(0)];
}
void run().then((v) => console.log("async", v, gen().join(",")));
