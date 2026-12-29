// `in` is the only thing in these functions that can throw: the caller must still see it
const loose = (v: unknown): any => v;
function has(o: any): string {
  return "a" in o ? "has a" : "no a";
}
function viaProxy(): string {
  const trapped: any = new Proxy(
    {},
    {
      has(): boolean {
        throw new Error("trap says no");
      },
    },
  );
  return has(trapped);
}
function attempt(run: () => string): void {
  try {
    console.log(run());
  } catch (e) {
    console.log("caught " + (e instanceof TypeError ? "TypeError" : (e as Error).message));
  }
}
attempt(() => has(loose({ a: 1 })));
attempt(() => has(loose({ b: 1 })));
attempt(() => has(loose(5)));
attempt(viaProxy);
console.log("done");
