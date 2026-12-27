const assigned = Buffer.alloc(4);
const loose: any = assigned;
Object.assign(loose, {
  readInt16BE: function () {
    return "own string";
  },
});
console.log(loose.readInt16BE(0), `${assigned.readInt16BE(0)}`);
