#!/bin/bash
# The controls of the rows lane, each required to FIRE. Run from the tree under test; $1 = rows.mjs.
set -u
R=$1; D=$(dirname "$R")/controls; bad=0
mkdir -p lab-controls && cp "$D"/*.ts lab-controls/
want() { # label, expected exit, pattern, command...
  local label=$1 code=$2 pat=$3; shift 3
  "$@" > lab-controls/log 2>&1; local got=$?
  if [ $got = $code ] && grep -qE "$pat" lab-controls/log; then echo "CONTROL $label: fired"; else echo "CONTROL $label: DID NOT FIRE (exit $got, want $code)"; bad=1; cat lab-controls/log; fi
  grep -E '^(row|lab-controls|[0-9]+ programs|ERROR)' lab-controls/log
}
want "differing row" 1 'differs\.ts \| ok \| DIFF \| DIFF' node "$R" --files lab-controls/differs.ts
want "stderr line only compiled" 1 'stderr-compiled\.ts \| ok \| DIFF \| DIFF' node "$R" --files lab-controls/stderr-compiled.ts
want "stderr line only on Node" 1 'stderr-node\.ts \| ok \| DIFF \| DIFF' node "$R" --files lab-controls/stderr-node.ts
want "row that does not compile" 1 'refused\.ts \| ok \| BUILD \| BUILD' node "$R" --files lab-controls/refused.ts
want "missing row name" 2 'not found in this tree: row 99999999' node "$R" --rows 99999999
want "every named program runs" 1 '^3 programs, 2 failed' node "$R" --files "lab-controls/plain.ts lab-controls/differs.ts lab-controls/refused.ts"
# a string created and never released, planted in the RC audit's own entry: the sanitized cells must fail, the plain ones pass
f=packages/runtime/src/scr_console.c; cp $f lab-controls/console.orig
python3 - <<'PY'
import re
p='packages/runtime/src/scr_console.c'
s=open(p).read()
s,n=re.subn(r'(\n[^\n;]*\bscr_rc_audit_at_exit\s*\([^)]*\)\s*\{)', r'\1\n  (void)scr_str_new("planted leak", 12);', s, count=1)
assert n==1, 'no audit function to plant in'
open(p,'w').write(s)
PY
want "planted leak under san" 1 'plain\.ts \| ok \| ok \| ok \| DIFF/DIFF' node "$R" --files lab-controls/plain.ts --san
cp lab-controls/console.orig $f
exit $bad
