// The callee converts an object operand: the conversion is the program's own code and counts its runs.
'use strict';

let n = 0;
const text = { toString() { return 'c' + n++; } };
const json = { toJSON() { return n++; } };
function added(a, c) {
  return { value: a + c };
}
function printed(a, c) {
  return { value: a + JSON.stringify(c) };
}
function run() {
  const one = new Array(3);
  for (let i = 0; i < 3; i++) one[i] = added('x', text);
  console.log(one[0].value, one[1].value, one[2].value);
  const two = new Array(3);
  for (let i = 0; i < 3; i++) two[i] = printed('x', json);
  console.log(two[0].value, two[1].value, two[2].value);
}
run();
