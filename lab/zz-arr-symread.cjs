const mark = Symbol("mark");
const arr = [];
arr.push(1);
const bag = JSON.parse("{}");
bag[mark] = 1;
console.log(bag[mark], arr[mark]);
