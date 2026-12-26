// How the C backend spells each operation on a union value. Every emitter site goes through here, so that a representation other than the box is a
// change in this file. `of` names the union the value belongs to: the emitted value (or its IR type) where the site has one, ANY where it does not yet.
import type { IrType } from "../../ir/nodes.js";

/** The union a site works on: its id, its IR type, or the emitted value that carries the type. */
export type UnionOf = string | IrType | { readonly type: IrType };

type Text = string | number;

export const uc = {
  newF64: (_of: UnionOf, tag: Text, value: Text): string => `scr_union_new_f64(${tag}, ${value})`,
  newBool: (_of: UnionOf, tag: Text, value: Text): string => `scr_union_new_bool(${tag}, ${value})`,
  newRef: (_of: UnionOf, tag: Text, value: Text, retain: Text, release: Text, trace: Text): string =>
    `scr_union_new_ref(${tag}, ${value}, ${retain}, ${release}, ${trace})`,
  tag: (_of: UnionOf, value: Text): string => `${value}->tag`,
  peek: (_of: UnionOf, value: Text): string => `scr_union_peek(${value})`,
  getF64: (_of: UnionOf, value: Text): string => `scr_union_get_f64(${value})`,
  getBool: (_of: UnionOf, value: Text): string => `scr_union_get_bool(${value})`,
  retain: (_of: UnionOf, value: Text): string => `scr_union_retain(${value})`,
  release: (_of: UnionOf, value: Text): string => `scr_union_release(${value})`,
};
