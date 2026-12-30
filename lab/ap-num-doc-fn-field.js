class Box {
  /** @param {number[]} p */
  constructor(p) { this.items = p; }
}
function main() {
  const a = [];
  a.push(1);
  const box = new Box(a);
  a.push(2);
  console.log(box.items.length, JSON.stringify(box.items), box.items === a);
}
main();
