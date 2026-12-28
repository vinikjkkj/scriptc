/* Stage (a) of the typed second body: a census, no output change. For every method of a class compiled from JavaScript source, print what
 * its body is made of, so the grammar of the typed body is written from what the programs hold and not from guesses. Runs only when
 * SCRIPTC_TYPEDBODY_CENSUS names a file, and only appends to that file. */
import { appendFileSync } from "node:fs";
import type { IrModule } from "./nodes.js";

type Node = Record<string, unknown>;

/** One line per method: `method <TAB> kind[:detail]*count ...`. The detail is the name an operation carries (a lib call, an invoked
 * method, an operator, a field of `this`), so two methods of the same shape print the same line. */
export function typedBodyCensus(mod: IrModule, path: string): void {
  const lines: string[] = [];
  const classes = mod.classes ?? [];
  for (const fn of mod.functions) {
    const cls = classes.find((c) => fn.name.startsWith(`%${c.name}.`));
    if (cls === undefined) continue;
    const loc = (fn as unknown as { loc?: { file?: string } }).loc;
    if (loc?.file === undefined || !/\.[cm]?js$/.test(loc.file)) continue;
    const dynFields = new Set(cls.fields.filter((f) => f.type.kind === "dyn").map((f) => f.name));
    const seen = new Map<string, number>();
    let touchesDynField = false;
    const stack: unknown[] = [fn.body];
    while (stack.length > 0) {
      const n = stack.pop();
      if (n === null || typeof n !== "object") continue;
      if (Array.isArray(n)) {
        for (const x of n) stack.push(x);
        continue;
      }
      const o = n as Node;
      for (const [key, v] of Object.entries(o)) if (key !== "loc" && key !== "type") stack.push(v);
      const kind = o["kind"];
      if (typeof kind !== "string") continue;
      let detail = "";
      if (kind === "libCall") detail = String(o["fn"]);
      else if (kind === "call") detail = String(o["callee"]).startsWith(`%${cls.name}.`) ? "own-method" : "function";
      else if (kind === "dynInvoke") detail = String(o["method"]);
      else if (typeof o["op"] === "string") detail = String(o["op"]);
      else if (kind === "fieldGet" || kind === "fieldSet" || kind === "fieldIncDec") {
        const field = String(o["field"]);
        if (dynFields.has(field)) touchesDynField = true;
        detail = dynFields.has(field) ? "dyn" : "typed";
      }
      const tag = detail === "" ? kind : `${kind}:${detail}`;
      seen.set(tag, (seen.get(tag) ?? 0) + 1);
    }
    if (!touchesDynField) continue;
    const shape = [...seen].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, c]) => `${k}*${c}`);
    lines.push(`TB\t${fn.name}\t${loc.file.replace(/^.*node_modules[\\/]/, "")}\t${shape.join(" ")}`);
  }
  appendFileSync(path, `TBSUM\tmethods-with-a-dyn-field=${lines.length}\n${lines.join("\n")}\n`);
}
