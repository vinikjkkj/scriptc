// Async generator function EXPRESSIONS: returned from a factory, bound to a const, abandoned early with a finally.
function make(base: number): (n: number) => AsyncGenerator<number> {
  return async function* named(n) {
    try {
      for (let i = 0; i < n; i++) {
        await null;
        yield base + i;
      }
    } finally {
      console.log("closed", base);
    }
  };
}
async function main(): Promise<void> {
  const g = make(10);
  for await (const x of g(3)) console.log(x);
  for await (const x of g(3)) {
    console.log(x);
    break;
  }
  const inline = async function* () {
    yield "a";
    yield "b";
  };
  for await (const s of inline()) console.log(s);
}
main();
