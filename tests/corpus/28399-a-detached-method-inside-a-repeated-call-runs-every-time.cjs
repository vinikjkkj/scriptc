// A method taken off its object and called, and a sort comparator: two more ways into a body that no call of the callee names.
'use strict';

let n = 0;
class Box {
  bump(a) {
    n++;
    return a;
  }
}
const box = new Box();
function detached(a) {
  const m = box.bump;
  return { v: m(a) + n };
}
function compared(a) {
  const list = [2, 1];
  list.sort((x, y) => {
    n++;
    return x - y;
  });
  return { v: a + list[0] + n };
}
function run() {
  const one = new Array(3);
  for (let i = 0; i < 3; i++) one[i] = detached('x');
  console.log(one[0].v, one[1].v, one[2].v);
  const two = new Array(3);
  for (let i = 0; i < 3; i++) two[i] = compared('y');
  console.log(two[0].v, two[1].v, two[2].v);
}
run();
