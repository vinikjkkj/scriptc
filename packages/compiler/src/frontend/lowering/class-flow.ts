/* class-flow.ts -- which untyped writes stand between a prototype class's fields and a typed slot.
 *
 * REPORT MODE ONLY (SCRIPTC_CLASSFLOW=report): nothing here changes what is emitted. A field of a class is pinned to a checked-dynamic slot
 * by any write through an untyped receiver under its name, or under a computed key, whatever object the receiver holds (dynPinWanted). This
 * prints, for every constructor function the prototype-class recogniser finds, the writes that would pin its fields today, by name and site,
 * so the flow analysis that replaces the receiver-blind rule is built against the sites that exist.
 *
 * Not counted: Object.assign, Object.defineProperty and Reflect.set targets, which do not lower to a keyed write. */
import type * as ts from "../ts7/adapter.js";
import type { SrcLoc } from "../../ir/nodes.js";
import { isJsSourceFile } from "../program.js";
import { findProtoClasses } from "./proto-class.js";

export interface ClassFlowSite {
  /** The literal key, or null for a computed one. */
  key: string | null;
  /** The written value's typeKey, "dyn" when untyped, "%absent" for a delete. */
  type: string;
  loc: SrcLoc;
}

export function classFlowReportOn(): boolean {
  return process.env["SCRIPTC_CLASSFLOW"] === "report";
}

function summarize(sites: readonly ClassFlowSite[], shown: number): string {
  const types = new Map<string, number>();
  for (const s of sites) types.set(s.type, (types.get(s.type) ?? 0) + 1);
  const at = [...new Set(sites.map((s) => `${s.loc.file}@${s.loc.start}`))];
  const files = new Map<string, number>();
  for (const s of sites) files.set(s.loc.file, (files.get(s.loc.file) ?? 0) + 1);
  const fileList = [...files].sort((a, b) => b[1] - a[1]).map(([f, n]) => `${f.split("/").slice(-3).join("/")}:${n}`);
  const typeList = [...types].map(([t, n]) => `${t}:${n}`).join(",");
  return `writes=${sites.length} sites=${at.length} types={${typeList}} files=${files.size} {${fileList.slice(0, 12).join(",")}} at ${at.slice(0, shown).join(" ")}`;
}

export function classFlowReport(files: Iterable<ts.SourceFile>, sites: readonly ClassFlowSite[]): string[] {
  const out: string[] = [];
  const wanted = new Map<string, string[]>();
  for (const sf of files) {
    if (!isJsSourceFile(sf)) continue;
    for (const c of findProtoClasses(sf)) {
      // Record factories are not candidates. A data-only constructor is one, and is named when it shares a field with a class.
      if (c.methods.length === 0 && c.mergedMethods.length === 0) continue;
      const id = `${c.name} ${sf.fileName}@${c.ctor.getStart()}`;
      const reasons = [...new Set(c.bailouts.map((b) => b.split(" @")[0]!))];
      out.push(`[classflow] class ${id} fields=${c.fields.map((f) => f.name).join(",")} methods=${c.methods.length} refused=${reasons.join("|")}`);
      for (const f of c.fields) wanted.set(f.name, [...(wanted.get(f.name) ?? []), c.name]);
    }
  }
  const byName = new Map<string, ClassFlowSite[]>();
  const computed: ClassFlowSite[] = [];
  for (const s of sites) {
    if (s.key === null) computed.push(s);
    else if (wanted.has(s.key)) byName.set(s.key, [...(byName.get(s.key) ?? []), s]);
  }
  for (const name of [...wanted.keys()].sort()) {
    const named = byName.get(name);
    out.push(`[classflow] field ${name} classes=${wanted.get(name)!.length} ${named === undefined ? "no named write" : summarize(named, 6)}`);
  }
  out.push(`[classflow] computed-key ${summarize(computed, 30)}`);
  return out;
}
