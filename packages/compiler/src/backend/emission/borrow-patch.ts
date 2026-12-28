/* lab/cpucore: a hand patch of the emitted C, to time what borrowed parameters would give before anything is built. For the listed functions the
 * callee no longer releases the listed parameters; each caller either drops the retain it took from a plain local, or releases after the call. */
import { writeFileSync } from "node:fs";
import type { EmittedProgram } from "./emitter.js";

const SPEC: Record<string, string[]> = {"sc_f__x25_m53_feMul": ["sc_l_a_0", "sc_l_b_0", "sc_l_o_0"], "sc_f__x25_m53_feAdd": ["sc_l_a_0", "sc_l_b_0", "sc_l_o_0"], "sc_f__x25_m53_feSub": ["sc_l_a_0", "sc_l_b_0", "sc_l_o_0"], "sc_f__x25_m228_writeAscii": ["sc_l_out_0", "sc_l_str_0"], "sc_f__x25__x25_m315_SenderKeyMemoryStore_makeKey": ["sc_l_groupId_0", "sc_l_sender_0", "sc_l_this_0"], "sc_f__x25_m38_findAtIndex": ["sc_l_jid_0"], "sc_f__x25_m228_compareScratchSlice": ["sc_l_offsets_0", "sc_l_scratch_0"], "sc_f__x25_m38_toSignalSessionAddress": ["sc_l_jid_0", "sc_l_meJid_0", "sc_l_meLid_0"], "sc_f__x25__x25_m339_WaDeviceListMemoryStore_readLive": ["sc_l_this_0", "sc_l_userJid_0"], "sc_f__x25_m228_writeCanonicalUtf8": ["sc_l_jid_0", "sc_l_out_0"], "sc_f__x25__x25_m379_Packet__x25_dynSet": ["sc_l_key_0", "sc_l_this_0"], "sc_f__x25__x25_m379_Packet_readLengthCodedString_x25_1": ["sc_l_encoding_0", "sc_l_this_0"], "sc_f__x25_fn_dclpwx_0_x25_sink": ["sc_l_sink_0", "sc_l_sink_p1"], "sc_f__x25__x25_m379_Packet_readLengthCodedNumber_x25_0": ["sc_l_bigNumberStrings_0", "sc_l_signed_0", "sc_l_this_0"], "sc_f__x25__x25_m394_ColumnDefinition_get_x3a_schema": ["sc_l_this_0"], "sc_f__x25__x25_m394_ColumnDefinition_get_x3a_table": ["sc_l_this_0"], "sc_f__x25__x25_m493_WaSenderKeyMysqlStore_distributionTargetKey": ["sc_l_server_0", "sc_l_this_0", "sc_l_user_0"], "sc_f__x25_dyncallthis_2": ["sc_l_a_0", "sc_l_a_1", "sc_l_f_0", "sc_l_r_0"], "sc_f__x25__x25_m379_Packet_readInt32": ["sc_l_this_0"], "sc_f__x25__x25_m413_Command_execute_x25_0_x25_ns": ["sc_l_connection_0", "sc_l_packet_0", "sc_l_this_0"], "sc_f__x25__x25_m437_Execute_row_x25_ns": ["sc_l__connection_0", "sc_l_packet_0", "sc_l_this_0"]};

const esc = (s: string): string => s.replace(/[$]/g, "\\$&");
const SIMPLE = /^(\([^()]*\)\s*)?&?[A-Za-z_]\w*((->|\.)\w+)*$/;

function splitArgs(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim() !== "") out.push(cur.trim());
  return out;
}

interface Def { unit: number; start: number; end: number; ret: string; params: string[]; }

export function borrowPatch(program: EmittedProgram): EmittedProgram {
  const units = program.units.map((u) => u.join("").split("\n") as (string | null)[]);
  const log: string[] = [];
  const all = [...units, ...(program.header === null ? [] : [program.header.join("").split("\n") as (string | null)[]])];
  /* every top-level function body, by line */
  const bodies: { start: number; end: number }[][] = units.map((lines) => {
    const out: { start: number; end: number }[] = [];
    let start = -1;
    lines.forEach((l, i) => {
      if (start < 0 && l !== null && /^[A-Za-z].*\)\s*\{/.test(l) && !l.endsWith("}")) start = i;
      else if (start >= 0 && l === "}") {
        out.push({ start, end: i });
        start = -1;
      }
    });
    return out;
  });
  const bodyAt = (u: number, i: number): { start: number; end: number } | undefined => bodies[u]!.find((b) => b.start <= i && i <= b.end);

  let totalFns = 0;
  for (const [name, wanted] of Object.entries(SPEC)) {
    const n = esc(name);
    const defRe = new RegExp(`^(static\\s+)?([A-Za-z_][\\w ]*?[\\s*]+)${n}\\((.*?)\\)\\s*\\{`);
    const protoRe = new RegExp(`^(static\\s+|extern\\s+)?[A-Za-z_][\\w ]*[\\s*]+${n}\\(.*\\);\\s*(/\\*.*)?$`);
    const callRe = new RegExp(`^(\\s*)((?:[A-Za-z_]\\w*[\\s*]+)?[A-Za-z_][\\w>.\\-]*\\s*=\\s*)?${n}\\((.*)\\);(\\s*/\\*.*)?$`);
    const retRe = new RegExp(`^(\\s*)return ${n}\\((.*)\\);(\\s*/\\*.*)?$`);
    const word = new RegExp(`\\b${n}\\b(?!\\$)`, "g");
    let def: Def | undefined;
    const calls: { u: number; i: number; args: string[]; kind: "plain" | "ret" }[] = [];
    let why: string | undefined;
    for (let u = 0; u < all.length && why === undefined; u++) {
      const lines = all[u]!;
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (l === null || l === undefined || !l.includes(name)) continue;
        const occurrences = [...l.matchAll(word)];
        if (occurrences.length === 0) continue;
        if (occurrences.some((m) => l[m.index! + name.length] !== "(")) {
          if (!/^\s*\/\*/.test(l)) why = `referenced as a value: ${l.trim().slice(0, 120)}`;
          continue;
        }
        const d = defRe.exec(l);
        if (d && u < units.length) {
          const b = bodyAt(u, i);
          if (b) def = { unit: u, start: b.start, end: b.end, ret: d[2]!.trim(), params: splitArgs(d[3]!).map((p) => /(\w+)$/.exec(p)?.[1] ?? "") };
          continue;
        }
        if (protoRe.test(l) && !/^\s/.test(l)) continue;
        const r = retRe.exec(l);
        const c = r ? null : callRe.exec(l);
        if (occurrences.length !== 1 || (!r && !c) || u >= units.length) {
          why = `unsupported call form: ${l.trim().slice(0, 120)}`;
          continue;
        }
        calls.push({ u, i, args: splitArgs(r ? r[2]! : c![3]!), kind: r ? "ret" : "plain" });
      }
    }
    if (why === undefined && def === undefined) why = "no definition";
    if (why !== undefined) {
      log.push(`SKIP ${name}: ${why}`);
      continue;
    }
    const d = def!;
    const lines = units[d.unit]!;
    const borrowed: { pos: number; rel: string; drop: number[] }[] = [];
    for (const p of wanted) {
      const pos = d.params.indexOf(p);
      if (pos < 0) continue;
      const relRe = new RegExp(`^\\s*(\\w*release\\w*)\\(\\s*(?:\\([^()]*\\)\\s*)?${esc(p)}\\);\\s*$`);
      const assignRe = new RegExp(`(^|[^\\w.>])${esc(p)} = [^=]`);
      const drop: number[] = [];
      let rel = "";
      let assigned = false;
      for (let i = d.start + 1; i <= d.end; i++) {
        const l = lines[i];
        if (l === null || l === undefined) continue;
        const m = relRe.exec(l);
        if (m) {
          rel = m[1]!;
          drop.push(i);
        } else if (assignRe.test(l)) assigned = true;
      }
      if (assigned || drop.length === 0) {
        log.push(`PARAM ${name} ${p}: ${assigned ? "assigned" : "no release in the callee"}`);
        continue;
      }
      borrowed.push({ pos, rel, drop });
    }
    if (borrowed.length === 0) continue;
    if (calls.some((c) => borrowed.some((b) => !SIMPLE.test(c.args[b.pos] ?? "")))) {
      log.push(`SKIP ${name}: an argument is not a plain operand`);
      continue;
    }
    let dropped = 0;
    let after = 0;
    for (const b of borrowed) for (const i of b.drop) lines[i] = "";
    for (const c of calls) {
      const cl = units[c.u]!;
      const fnBody = bodyAt(c.u, c.i);
      const releases: string[] = [];
      for (const b of borrowed) {
        const arg = c.args[b.pos]!;
        let done = false;
        if (fnBody && /^[A-Za-z_]\w*$/.test(arg)) {
          const a = esc(arg);
          const uses = new RegExp(`(?<![\\w.>])${a}(?!\\w)`, "g");
          let count = 0;
          for (let i = fnBody.start; i <= fnBody.end; i++) count += (cl[i] ?? "").split("\n").join("").match(uses)?.length ?? 0;
          const defTemp = new RegExp(`^(\\s*(?:[A-Za-z_]\\w*[\\s*]+)?${a} = )(?:scr_\\w*retain\\w*|sc_rretain_\\w+)\\((\\s*(?:\\([^()]*\\)\\s*)?(sc_l_\\w+))\\);(.*)$`);
          for (let i = c.i - 1; i > fnBody.start && count === 2; i--) {
            const m = defTemp.exec(cl[i] ?? "");
            if (!m) continue;
            const local = esc(m[3]!);
            const touched = new RegExp(`(^|[^\\w.>])${local} = [^=]|release\\w*\\([^;]*(?<![\\w.>])${local}\\)`);
            let safe = true;
            for (let j = i + 1; j < c.i; j++) if (touched.test(cl[j] ?? "")) safe = false;
            if (safe) {
              cl[i] = `${m[1]}${m[2]};${m[4]}`;
              dropped++;
              done = true;
            }
            break;
          }
        }
        if (!done) {
          releases.push(`${b.rel}(${arg});`);
          after++;
        }
      }
      if (releases.length === 0) continue;
      const l = cl[c.i]!;
      const indent = /^\s*/.exec(l)![0];
      if (c.kind === "ret") {
        const body = l.trim().replace(/^return /, "").replace(/;(\s*\/\*.*)?$/, "");
        cl[c.i] = d.ret === "void" ? `${indent}{ ${body}; ${releases.join(" ")} return; }` : `${indent}{ __auto_type sc_bp_r = ${body}; ${releases.join(" ")} return sc_bp_r; }`;
      } else cl[c.i] = `${l} ${releases.join(" ")}`;
    }
    totalFns++;
    log.push(`PATCH ${name} params=${borrowed.length} calls=${calls.length} retainsDropped=${dropped} releasesAfter=${after} calleeReleasesRemoved=${borrowed.reduce((s, b) => s + b.drop.length, 0)}`);
  }
  log.push(`PATCHED ${totalFns} of ${Object.keys(SPEC).length}`);
  const out = process.env["SCRIPTC_BPATCH_LOG"];
  if (out) writeFileSync(out, log.join("\n") + "\n");
  else console.error(log.join("\n"));
  return { header: program.header, units: units.map((u) => [u.join("\n")]) };
}
