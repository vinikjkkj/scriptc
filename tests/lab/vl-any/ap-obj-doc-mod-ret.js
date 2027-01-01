/** @returns {{v:number}[]} */
function make() {
  const r = [];
  r.push({ v: 1 });
  keep = r;
  return r;
}
let keep = null;
const got = make();
got.push({ v: 2 });
console.log(keep.length, keep === got, JSON.stringify(keep));
