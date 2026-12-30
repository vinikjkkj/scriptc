class Box {
  /** @param {{v:number}[]} p */
  constructor(p) { this.items = p; }
}
function main() {
  const a = [];
  a.push({ v: 1 });
  const box = new Box(a);
  a.push({ v: 2 });
  console.log(box.items.length, JSON.stringify(box.items), box.items === a);
}
main();
