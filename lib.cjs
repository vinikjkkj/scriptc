// step a: the walked part of the bundle alone. Keeps everything before the generated namespace and calls, with
// unknown arguments, every member the rest of the file takes from a holder. argv: bundle, output directory
const fs = require('fs')
const src = fs.readFileSync(process.argv[2], 'utf8'), out = process.argv[3]
const cut = src.indexOf('j.waproto=')
const head = src.slice(0, cut), rest = src.slice(cut)
const taken = new Set()
for (const m of rest.matchAll(/(?<![A-Za-z0-9_$.])(M|P|S|_)\.([A-Za-z_$][A-Za-z0-9_$]*)/g)) taken.add(`${m[1]}.${m[2]}`)
const uses = [...taken].filter((t) => t !== 'S._shared' && t !== 'S.create' && t !== 'P.create')
  .map((t) => `  if (a) b(${t}); ${t} && typeof ${t} === "function" && b(${t}(a, b, c, d));`)
fs.mkdirSync(`${out}/lib`, { recursive: true })
fs.writeFileSync(`${out}/lib/index.js`, `${head}
var Msg = {};
Msg.encode = function (m, w) { w || (w = (S._shared || (S._shared = S.create())).reset()); w.uint32(m.a).string(m.b).fork().bytes(m.c).ldelim(); return w };
Msg.decode = function (r, l) { r instanceof P || (r = P.create(r)); var o = {}; o.a = r.uint32(); o.b = r.bytes(); return o };
module.exports.Msg = Msg;
module.exports.use = function (a, b, c, d) {
${uses.join('\n')}
};
`)
fs.writeFileSync(`${out}/lib/package.json`, '{ "name": "l", "private": true }\n')
fs.writeFileSync(`${out}/lib/index.d.ts`, 'export declare const Msg: any\n')
fs.writeFileSync(`${out}/tsconfig.json`, '{ "compilerOptions": { "target": "ES2020", "module": "CommonJS", "moduleResolution": "Node", "strict": true, "lib": ["ES2020", "dom"] } }\n')
fs.writeFileSync(`${out}/main.ts`, "import { Msg } from './lib'\nconsole.log(Msg.encode({ a: 1 }).finish(), Msg.decode(new Uint8Array(0)).a)\n")
console.log(`head ${head.length} bytes, members taken ${taken.size}: ${[...taken].join(' ')}`)
