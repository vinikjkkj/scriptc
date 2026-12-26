// A module namespace held untyped: a member the program never calls, whose body has no lowering, does not fail the build.
async function main(): Promise<void> {
  const box: unknown = await import("./lib.ts");
  const r = box as Record<string, unknown>;
  console.log(typeof r["direct"], typeof r["through"], typeof r["fine"]);
  console.log(Reflect.apply(r["fine"] as (a: string) => string, undefined, ["x"]));
}
void main();
