// How the C backend spells each operation on a union value. Every emitter site goes through here, so that a representation other than the box is a
// change in this file. `of` names the union the value belongs to: the emitted value (or its IR type) where the site has one, ANY where it does not yet.
import { unionCheck as ck, type UnionOf } from "../union-check.js";
export type { UnionOf };

type Text = string | number;

const op = (of: UnionOf, value: Text, out: string): string => {
  ck(of, String(value));
  return out;
};
const make = (of: UnionOf, tag: Text, ctor: "f64" | "bool" | "ref", out: string): string => {
  ck(of, undefined, tag, ctor);
  return out;
};

export const uc = {
  newF64: (of: UnionOf, tag: Text, value: Text): string => make(of, tag, "f64", `scr_union_new_f64(${tag}, ${value})`),
  newBool: (of: UnionOf, tag: Text, value: Text): string => make(of, tag, "bool", `scr_union_new_bool(${tag}, ${value})`),
  newRef: (of: UnionOf, tag: Text, value: Text, retain: Text, release: Text, trace: Text): string =>
    make(of, tag, "ref", `scr_union_new_ref(${tag}, ${value}, ${retain}, ${release}, ${trace})`),
  tag: (of: UnionOf, value: Text): string => op(of, value, `${value}->tag`),
  peek: (of: UnionOf, value: Text): string => op(of, value, `scr_union_peek(${value})`),
  getF64: (of: UnionOf, value: Text): string => op(of, value, `scr_union_get_f64(${value})`),
  getBool: (of: UnionOf, value: Text): string => op(of, value, `scr_union_get_bool(${value})`),
  retain: (of: UnionOf, value: Text): string => op(of, value, `scr_union_retain(${value})`),
  release: (of: UnionOf, value: Text): string => op(of, value, `scr_union_release(${value})`),
};
