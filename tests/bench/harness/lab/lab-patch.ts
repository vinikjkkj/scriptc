/* lab/backlogcore: a hand patch of the emitted C, piece c: a reference handed over at its last use. `t = retain(v); ...; release(v);` in one straight
 * line, v not named in between and nothing in between but plain assignments (no call at all, releases included), becomes `t = v; ...` with no release. SCRIPTC_LAB=c removes
 * the pairs; c,count also counts each removed pair when it runs (sc_lab_pairs, printed by the patched runtime). */
import type { EmittedProgram } from "./emitter.js";

const RETAIN = /^(\s*(?:[A-Za-z_][\w \t*]*?[ \t*])?\w+ = )(\w*retain\w*)\((\w+)\);(\s*\/\*.*\*\/)?$/;
const CAST = /\((?:const )?(?:struct )?[A-Za-z_]\w* ?\*+\)/g;
const PLAIN = /^\s*(?:[A-Za-z_][\w \t*]*?[ \t*])?[A-Za-z_][\w.>\-]* = &?[A-Za-z_][\w.>\-]*;(\s*\/\*.*\*\/)?$/;

export function labPatch(program: EmittedProgram): EmittedProgram {
  const pieces = (process.env["SCRIPTC_LAB"] ?? "").split(",");
  if (pieces.includes("b")) program = oneBoxPerRecord(program);
  if (!pieces.includes("c")) return program;
  const count = pieces.includes("count");
  let removed = 0;
  const shapes = new Map<string, number>();
  const units = program.units.map((u) => {
    const lines = u.join("").split("\n") as (string | null)[];
    let touched = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line === null || line === undefined) continue;
      const m = RETAIN.exec(line);
      if (!m) continue;
      const v = m[3]!;
      const release = new RegExp(`^\\s*\\w*release\\w*\\(${v}\\);(\\s*/\\*.*\\*/)?$`);
      const named = new RegExp(`(?<![\\w.>])${v}(?!\\w)`);
      for (let j = i + 1; j < lines.length && j < i + 16; j++) {
        const next = lines[j];
        if (next === null || next === undefined) continue;
        if (release.test(next)) {
          lines[i] = `${m[1]}${v};${m[4] ?? ""}`;
          lines[j] = count ? "  sc_lab_pairs++;" : null;
          removed++;
          touched = true;
          shapes.set(m[2]!, (shapes.get(m[2]!) ?? 0) + 1);
          break;
        }
        if (named.test(next)) break;
        /* no call of any kind in between: a release can run a teardown and free what the local borrowed */
        if (PLAIN.test(next.replace(CAST, "")) || next === "  sc_lab_pairs++;") continue;
        break;
      }
    }
    let text = lines.filter((l) => l !== null).join("\n");
    if (touched && count) text = text.replace(/^(#include [^\n]*\n)(?![\s\S]*^#include )/m, "$1extern unsigned long long sc_lab_pairs;\n");
    return [text];
  });
  console.error(`LABPATCH c sites=${removed} ${JSON.stringify([...shapes].sort((a, b) => b[1] - a[1]).slice(0, 8))}`);
  return { header: program.header, units };
}

/* Piece b: a member get that converts a record made of functions and getters only to an untyped object keeps that object IN THE RECORD (one slot
 * past its fields, traced and released with it), instead of building it (one function box a member) at every read. No name takes part in the
 * choice; a record with any other member is converted at each read as before. */
const GETTER = /^(\s*)return (scr_dyn_origin_mark_t\((sc_td_\w+)\((\(\(\w+ \*\)o\)->\w+)\), \(void \*\)\(\(\w+ \*\)o\)->\w+, "record:.*\));$/;

function oneBoxPerRecord(program: EmittedProgram): EmittedProgram {
  const texts = program.units.map((u) => u.join(""));
  const all = texts.join("\n");
  const count = (process.env["SCRIPTC_LAB"] ?? "").split(",").includes("count");
  const kept = new Map<string, string>(); /* helper -> record id */
  for (const m of all.matchAll(/^ScrDyn \*(sc_td_\w+)\(sc_rs_(r\w+) \*v\) \{ \/\* to-dyn record:[^\n]*\n([\s\S]*?)\n\}/gm)) {
    const body = m[3]!;
    const sets = body.match(/scr_dyn_obj_set_lit\([^\n]*/g) ?? [];
    const getters = body.match(/ScrDyn \*sc_[gs] = [^\n]*/g) ?? [];
    if (sets.length + getters.length === 0 || /scr_dyn_obj_set\(|scr_dyn_arr_push|scr_dyn_key_set/.test(body)) continue;
    if (!sets.every((l) => /, sc_df[bs]_\w+\(/.test(l)) || !getters.every((l) => /= (sc_df[bs]_\w+\(|NULL;)/.test(l))) continue;
    const r = m[2]!;
    const whole = [`sc_rnew_${r}`, `sc_rrelease_${r}`, `sc_rtrace_${r}`].every((f) => new RegExp(`^[\\w *]*\\b${f}\\([^;]*\\{`, "m").test(all));
    if (whole) kept.set(m[1]!, r);
  }
  const read = new Set<string>();
  let patched = 0;
  const lines = texts.map((t) => t.split("\n"));
  for (const unit of lines) {
    for (let i = 0; i < unit.length; i++) {
      const g = GETTER.exec(unit[i]!);
      if (!g || !kept.has(g[3]!)) continue;
      const r = kept.get(g[3]!)!;
      patched++;
      read.add(r);
      unit[i] = `${g[1]}{ sc_rs_${r} *rec = ${g[4]}; ScrDyn **slot = rec->rc == SIZE_MAX ? NULL : (ScrDyn **)(rec + 1); if (slot && *slot) return scr_dyn_retain(*slot); ScrDyn *d = ${g[2]}; if (slot && d) { *slot = scr_dyn_retain(d);${count ? " extern unsigned long long sc_lab_boxes; sc_lab_boxes++;" : ""} } return d; }`;
    }
  }
  const done: string[] = [];
  for (const r of read) {
    for (const unit of lines) {
      let inside = "";
      for (let i = 0; i < unit.length; i++) {
        const l = unit[i]!;
        const def = new RegExp(`^[\\w *]*\\b(sc_r(?:new|release|trace)_${r})\\([^;]*\\{`).exec(l);
        if (def) inside = def[1]!;
        if (l === "}") inside = "";
        if (inside === `sc_rnew_${r}` && l.includes("scr_cyc_alloc_k(sizeof *o, ")) {
          unit[i] = `${l.replace("sizeof *o, ", "sizeof *o + sizeof(ScrDyn *), ")} *(ScrDyn **)(o + 1) = NULL;`;
          done.push(`new ${r}`);
        } else if (inside === `sc_rrelease_${r}` && l.includes("scr_cyc_on_dead(o);")) {
          unit[i] = `${l} if (*(ScrDyn **)(o + 1)) scr_dyn_release(*(ScrDyn **)(o + 1));`;
          done.push(`release ${r}`);
        } else if (inside === `sc_rtrace_${r}` && l.includes(`*o = (sc_rs_${r} *)o0;`)) {
          unit[i] = `${l} visit(*(ScrDyn **)(o + 1), ctx);`;
          done.push(`trace ${r}`);
        }
      }
    }
  }
  if (done.length !== 3 * read.size) throw new Error(`lab piece b: patched ${done.join(", ")} for ${[...read].join(", ")}`);
  console.error(`LABPATCH b records=${[...read].join(",") || "none"} of ${new Set(kept.values()).size} function-only, getters=${patched}`);
  return { header: program.header, units: lines.map((u) => [u.join("\n")]) };
}
