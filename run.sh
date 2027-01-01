set -eu
cd "$GITHUB_WORKSPACE/lab/tests/bench/harness/ceil"
python3 - <<'PY'
p='gen.py'; s=open(p).read(); a="o.append('%s.prototype.%s = function (%s) { %s }' % (name, m, p, b))"
assert s.count(a)==1
open(p,'w').write(s.replace(a, "o.append('%s.prototype.%s = function %s__%s(%s) { %s }' % (name, m, name, m, p, b))"))
PY
mkdir -p es
python3 -I gen.py es
printf '{"name":"zapo-protogen","private":true}\n' > es/package.json
printf '{ "compilerOptions": { "target": "ES2020", "module": "CommonJS", "moduleResolution": "Node", "strict": true, "lib": ["ES2020", "dom"] } }\n' > tsconfig.json
grep -c 'function Writer__uint32' es/es5.js
cli=$GITHUB_WORKSPACE/wt/packages/cli/dist/main.js
export NODE_PATH=
for a in es5main es5mix es5mix2; do
  if node "$cli" build $a.ts --backend llvm --provenance-sources -o /tmp/$a.bin > /tmp/$a.log 2>&1; then echo "BUILD $a ok"; else echo "BUILD $a FAILED"; grep -m5 -a error /tmp/$a.log; fi
done
for r in 1 2 3; do for a in es5main es5mix es5mix2; do [ -x /tmp/$a.bin ] && N=100000 /tmp/$a.bin | sed "s/^/CEIL $a rep=$r /"; done; done
sudo sysctl -q -w kernel.perf_event_paranoid=-1 kernel.kptr_restrict=0
N=200000 perf record -e task-clock -c 100000 --call-graph dwarf -o /tmp/perf.data /tmp/es5main.bin
perf script --no-inline -i /tmp/perf.data -F ip,sym > /tmp/perf.txt 2>/dev/null
python3 -I "$GITHUB_WORKSPACE/lab/own.py" /tmp/perf.txt
