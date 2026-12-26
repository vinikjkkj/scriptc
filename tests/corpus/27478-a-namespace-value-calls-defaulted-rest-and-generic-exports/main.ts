// A module namespace held as an untyped value: every function export is callable through it, defaulted, rest and generic ones included.
import * as st from "./lib.ts";

async function main(): Promise<void> {
  const box: unknown = await import("./lib.ts");
  const r = box as Record<string, unknown>;
  const call = (k: string, ...args: unknown[]): unknown => Reflect.apply(r[k] as (...a: unknown[]) => unknown, undefined, args);
  console.log(await call("ensure", "a"), await call("ensure", "b", { prefix: "p" }, 5), await call("ensure", "c", undefined, 7));
  console.log(call("opt", 1), call("opt", 2, "x"), call("rest", "h"), call("rest", "t", 1, 2), call("same", 4), call("same", "s"));
  for (const k of ["ensure", "opt", "rest", "same"]) console.log(k, typeof r[k], Reflect.get(r[k] as object, "name"), r[k]);
  console.log(r["ensure"] === r["ensure"], r["opt"] === (st.opt as unknown), r["rest"] === (st.rest as unknown));
  const whole: unknown = st;
  console.log((whole as Record<string, unknown>)["ensure"] === r["ensure"]);
  call("bump");
  console.log(r["counter"], st.counter);
}
void main();
