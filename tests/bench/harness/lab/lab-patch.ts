/* lab/backlogcore: a hand patch of the emitted C, piece c: a reference handed over at its last use. `t = retain(v); ...; release(v);` in one straight
 * line, v not named in between and nothing in between that can observe, throw or branch, becomes `t = v; ...` with no release. SCRIPTC_LAB=c removes
 * the pairs; c,count also counts each removed pair when it runs (sc_lab_pairs, printed by the patched runtime). */
import type { EmittedProgram } from "./emitter.js";

const RETAIN = /^(\s*(?:[A-Za-z_][\w \t*]*?[ \t*])?\w+ = )(\w*retain\w*)\((\w+)\);(\s*\/\*.*\*\/)?$/;
const OTHER_RELEASE = /^\s*\w*release\w*\([\w.>\-]+\);(\s*\/\*.*\*\/)?$/;
const NEW_REF = /^\s*(?:Scr\w+ \*)?\w+ = scr_union_new_ref\([^;]*\);(\s*\/\*.*\*\/)?$/;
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
        if (OTHER_RELEASE.test(next) || NEW_REF.test(next) || PLAIN.test(next.replace(CAST, "")) || next === "  sc_lab_pairs++;") continue;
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

/* Piece b: a member get that converts a record made of functions and getters only to an untyped object keeps the object per record, instead of
 * building it (one function box a member) at every read. No name takes part in the choice. */
const GETTER = /^(\s*)return (scr_dyn_origin_mark_t\((sc_td_\w+)\((\(\(\w+ \*\)o\)->\w+)\), \(void \*\)\(\(\w+ \*\)o\)->\w+, "record:.*\));$/;

function oneBoxPerRecord(program: EmittedProgram): EmittedProgram {
  const texts = program.units.map((u) => u.join(""));
  const functionsOnly = new Set<string>();
  for (const text of texts) {
    for (const m of text.matchAll(/^ScrDyn \*(sc_td_\w+)\([^)]*\) \{ \/\* to-dyn record:[^\n]*\n([\s\S]*?)\n\}/gm)) {
      const body = m[2]!;
      const sets = body.match(/scr_dyn_obj_set_lit\([^\n]*/g) ?? [];
      const getters = body.match(/ScrDyn \*sc_[gs] = [^\n]*/g) ?? [];
      if (sets.length + getters.length === 0 || /scr_dyn_obj_set\(|scr_dyn_arr_push|scr_dyn_key_set/.test(body)) continue;
      if (sets.every((l) => /, sc_df[bs]_\w+\(/.test(l)) && getters.every((l) => /= (sc_df[bs]_\w+\(|NULL;)/.test(l))) functionsOnly.add(m[1]!);
    }
  }
  let patched = 0;
  const units = texts.map((text) => [
    text
      .split("\n")
      .map((line) => {
        const m = GETTER.exec(line);
        if (!m || !functionsOnly.has(m[3]!)) return line;
        patched++;
        return `${m[1]}{ static const void *k[64]; static ScrDyn *b[64]; static int n; const void *s = (const void *)${m[4]}; for (int i = 0; i < n; i++) if (k[i] == s) return scr_dyn_retain(b[i]); ScrDyn *d = ${m[2]}; if (n < 64 && d != NULL) { k[n] = s; b[n++] = scr_dyn_retain(d); } return d; }`;
      })
      .join("\n"),
  ]);
  console.error(`LABPATCH b records=${[...functionsOnly].length} getters=${patched}`);
  return { header: program.header, units };
}
