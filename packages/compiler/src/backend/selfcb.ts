import type { IrType } from "../ir/nodes.js";

/* CALLBACKS STORED ON THEIR OWN OBJECT (runtime scr_selfcb_free), behind SCRIPTC_SELFCB=1, off by default. A class instance that keeps a
 * closure capturing itself in one of its function or dynamic fields is a cycle: where a release leaves the instance alive, both backends ask
 * the runtime whether every reference left is such a capture. The rule is by shape, never by name. */

/** The fields of a class that can hold such a closure, and the mask of the dynamic ones; null when the switch is off or there is none. */
export function selfcbFields<T extends { type: IrType }>(fields: readonly T[]): { fields: T[]; dynMask: number } | null {
  if (process.env["SCRIPTC_SELFCB"] !== "1") return null;
  const held = fields.filter((f) => f.type.kind === "func" || f.type.kind === "dyn").slice(0, 32);
  if (held.length === 0) return null;
  const dynMask = held.reduce((m, f, i) => (f.type.kind === "dyn" ? (m | (1 << i)) >>> 0 : m), 0);
  return { fields: held, dynMask };
}
