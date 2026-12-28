// DIAG (lab only): prints in zapo's media decrypt pump. usage: node zapo-diag.mjs <WaMediaCrypto.ts|.js>...
// What arrived and what was fed to the HMAC and the decipher are copied as they pass, then compared and hashed by 64 KiB
// block, so that two runtimes that chunk differently can still be compared line by line. Throws when an anchor is missing.
import { readFileSync, writeFileSync } from "node:fs";

for (const file of process.argv.slice(2)) {
  let source = readFileSync(file, "utf8");
  if (source.includes("diagArrival")) continue;
  const ts = file.endsWith(".ts");
  const require_ = !ts && source.includes('require("node:crypto")');
  const after = (anchor, text) => {
    const found = source.match(anchor);
    if (!found) throw new Error(`${file}: no ${anchor}`);
    const at = found.index + found[0].length;
    source = `${source.slice(0, at)}\n${text}${source.slice(at)}`;
  };
  const before = (anchor, text) => {
    const found = source.match(anchor);
    if (!found) throw new Error(`${file}: no ${anchor}`);
    source = `${source.slice(0, found.index)}${text}\n        ${source.slice(found.index)}`;
  };
  const sha = require_ ? 'require("node:crypto").createHash' : "createHash";
  const u8 = ts ? ": Uint8Array" : "";
  after(/const trailingScratch = new Uint8Array\([^)]*\);?/, `
    const diagArrival = new Uint8Array(8 * 1024 * 1024);
    const diagFed = new Uint8Array(8 * 1024 * 1024);
    let diagArrived = 0;
    let diagFedTotal = 0;
    let diagChunks = 0;
    const diagSizes${ts ? ": string[]" : ""} = [];
    const diagLine = (name${ts ? ": string" : ""}, bytes${u8}) => {
        const blocks${ts ? ": string[]" : ""} = [];
        for (let o = 0; o < bytes.length; o += 65536) blocks.push(${sha}('sha256').update(bytes.subarray(o, o + 65536)).digest('hex').slice(0, 8));
        console.error('diag d ' + name + ' total=' + bytes.length + ' sha=' + ${sha}('sha256').update(bytes).digest('hex').slice(0, 16));
        console.error('diag d ' + name + ' blocks ' + blocks.join(','));
    };`);
  after(/const bytes = [^\n]*toChunkBytes[^\n]*\(chunk\);?/, `
            diagArrival.set(bytes, diagArrived);
            diagArrived += bytes.length;
            if (diagSizes.length < 40) diagSizes.push(String(bytes.length));
            diagChunks++;`);
  after(/hmac\.update\(part\);?/, `
        diagFed.set(part, diagFedTotal);
        diagFedTotal += part.length;`);
  before(/const signature = hmac\.digest\(\)/, `
            console.error('diag d chunks=' + diagChunks + ' sizes=' + diagSizes.join(','));
            diagLine('arrival', diagArrival.subarray(0, diagArrived));
            diagLine('fed', diagFed.subarray(0, diagFedTotal));
            let diagAt = 0;
            while (diagAt < diagFedTotal && diagFed[diagAt] === diagArrival[diagAt]) diagAt++;
            console.error('diag d fed leaves arrival at ' + (diagAt === diagFedTotal ? 'nowhere' : String(diagAt)) + ' of ' + diagFedTotal);
            let diagTail = '';
            for (let i = 0; i < trailingScratch.length; i++) diagTail += ' ' + String(trailingScratch[i]);
            let diagLast = '';
            for (let i = diagArrived - trailingScratch.length; i < diagArrived; i++) diagLast += ' ' + String(diagArrival[i]);
            console.error('diag d trailing' + diagTail);
            console.error('diag d last-arrived' + diagLast);`);
  after(/const signature = hmac\.digest\(\)[^\n]*/, `
            let diagSig = '';
            for (let i = 0; i < signature.length; i++) diagSig += ' ' + String(signature[i]);
            console.error('diag d computed' + diagSig);`);
  writeFileSync(file, source);
  console.log(`diag prints in ${file}`);
}
