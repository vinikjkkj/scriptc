// Functions that declare their receiver, handed out by name and by a factory, the way ip-address shares methods.
import type { A, B } from "./main.ts";
export function bigger(this: A | B, o: A | B): boolean {
  return this.size() > o.size() && this.n > 0;
}
export function isForm(limit: number) {
  return function isCorrectForm(this: A | B) {
    return this.size() > limit;
  };
}
export function grow(this: A, by: number): number {
  this.n += by;
  return this.n;
}
