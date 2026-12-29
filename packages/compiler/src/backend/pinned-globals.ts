/* The module globals whose values live until exit, which the cycle collector does not walk through (scr_cycle.c, "pinned nodes").
 *
 * The proof is the binding: it is never assigned after its initialiser (`mutable` is false for const, class and the other declarations that
 * cannot be assigned) or the slot is one the compiler itself assigns once (`assignedOnce`: the table behind a class's run-time prototype
 * members), and nothing releases a module global before the program's end. A pinned node is only not traced: whatever it holds keeps
 * the count of that reference, so a member it drops later is collected as before. */
import type { IrGlobal } from "../ir/nodes.js";

export function pinnedGlobals(globals: readonly IrGlobal[], tracedShapes: ReadonlySet<string>): IrGlobal[] {
  const seen = new Set<string>();
  return globals.filter((g) => {
    if ((g.mutable && g.assignedOnce !== true) || seen.has(g.id)) return false;
    seen.add(g.id);
    switch (g.type.kind) {
      case "dyn":
      case "func":
        return true;
      case "object":
        return tracedShapes.has(`object:${g.type.className}`);
      case "record":
        return tracedShapes.has(`record:${g.type.shapeId}`);
      default:
        return false;
    }
  });
}
