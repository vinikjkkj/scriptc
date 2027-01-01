set -u
cd "$GITHUB_WORKSPACE/lab/lab/codecprobe"
printf '{ "compilerOptions": { "target": "ES2020", "module": "CommonJS", "moduleResolution": "Node", "strict": true, "lib": ["ES2020", "dom"] } }\n' > tsconfig.json
node "$GITHUB_WORKSPACE/wt/node_modules/typescript/bin/tsc" p.ts proto.ts --outDir nodeout --module commonjs --target es2022 --noCheck
mkdir -p nodeout/spec/proto; cp spec/proto/index.js spec/proto/package.json nodeout/spec/proto/
node nodeout/p.js > node.out 2> node.err; echo "PROBE node rc=$?"; cut -c1-300 node.out; cat node.err
bad=0
for be in c llvm; do
  if ! node "$GITHUB_WORKSPACE/wt/packages/cli/dist/main.js" build p.ts --backend $be --provenance-sources -o p-$be.bin > build-$be.log 2>&1; then echo "PROBE $be BUILDFAIL"; grep -a -A4 'error SC' build-$be.log | head -40; bad=1; continue; fi
  ./p-$be.bin > $be.out 2> $be.err; echo "PROBE $be rc=$?"
  if cmp -s node.out $be.out && cmp -s node.err $be.err; then echo "PROBE $be SAME"; else echo "PROBE $be DIFF"; diff node.out $be.out | head -8 | cut -c1-300; diff node.err $be.err | head -8; bad=1; fi
done
exit $bad
