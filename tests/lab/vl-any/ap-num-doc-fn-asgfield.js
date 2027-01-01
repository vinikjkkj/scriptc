function run() {
  const a = [];
  a.push(1);
  /** @type {{ items: number[] }} */
  const box = { items: [] };
  box.items = a;
  a.push(2);
  console.log(box.items.length, box.items === a, JSON.stringify(box.items));
}
run();
