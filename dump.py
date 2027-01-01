# lab only: append a dump of every node's set to a copy of call-tree.ts (old or new solver)
import sys
p=sys.argv[1]; s=open(p,encoding='utf-8',newline='').read()
def rep(a,b):
    global s; assert s.count(a)==1,(a,s.count(a)); s=s.replace(a,b)
if 'FLOWS.push(this)' in s: rep('FLOWS.push(this);','FLOWS.push(this); LAB.push(this);')
else:
    a='  readonly on: ((o: Ob) => void)[] = [];\n'; rep(a,a+'  constructor() { LAB.push(this); }\n')
rep('export function reportCallTrees(','''const LAB: Flow[] = [];
function labDump(walks: Iterable<Walk>): void {
  const desc = (o: any): string => `${o.kind}:${o.node?.pos ?? -1}:${String(o.name).replace(/\\.\\d+/g, "")}`;
  const named = new Map<string, Set<string>>();
  const put = (key: string, f: any): void => {
    if (f === null || f === undefined) return;
    let set = named.get(key);
    if (set === undefined) named.set(key, (set = new Set()));
    for (const o of f.has) set.add(desc(o));
  };
  for (const w of walks as any) {
    for (const o of w.objects) {
      for (const [n, f] of o.slots) put(`slot ${desc(o)} ${n}`, f);
      put(`any ${desc(o)}`, o.any);
      put(`star ${desc(o)}`, o.star);
    }
    for (const e of w.every) {
      const at = e.fn === null ? -1 : e.fn.pos;
      for (const [n, f] of e.vars) put(`var ${at} ${n}`, f);
      put(`this ${at}`, e.self);
      put(`ret ${at}`, e.ret);
    }
  }
  const lines = [...named].map(([k, v]) => `${k} = ${[...v].sort().join(" ")}`);
  for (const f of LAB) {
    const set = [...f.has].map(desc).sort().join(" ");
    if (set !== "") lines.push(`node ${set}`);
  }
  process.getBuiltinModule("node:fs").writeFileSync(process.env["SCRIPTC_CALLTREE_DUMP"]!, lines.sort().join("\\n") + "\\n");
}
export function reportCallTrees(''')
rep('  write(`CALLTREE files ','  if (process.env["SCRIPTC_CALLTREE_DUMP"]) labDump(walks.values());\n  write(`CALLTREE files ')
open(p,'w',encoding='utf-8',newline='').write(s)
