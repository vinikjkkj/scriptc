// The prototype-keeping clone over a plain dictionary, with `as` casts around the calls; a null prototype stays null.
function cloneMessage(value: Record<string, unknown>): Record<string, unknown> {
  return Object.create(
    Object.getPrototypeOf(value) as object | null,
    Object.getOwnPropertyDescriptors(value),
  ) as Record<string, unknown>;
}

function set(container: Record<string, unknown>, path: string[], depth: number, root: Record<string, unknown>): Record<string, unknown> {
  const head = path[depth]!;
  const value = container[head];
  if (value === null || value === undefined) return container;
  let next: unknown;
  if (depth === path.length - 1) next = "E" + String(value);
  else if (typeof value === "object") next = set(value as Record<string, unknown>, path, depth + 1, root);
  else return container;
  if (next === value) return container;
  const target = container === root ? container : cloneMessage(container);
  target[head] = next;
  return target;
}

const shared: Record<string, unknown> = JSON.parse('{"inner":{"kind":2,"other":{"z":1}},"b":true}');
const data: Record<string, unknown> = { ...shared };
set(data, ["inner", "kind"], 0, data);
console.log(JSON.stringify(data), JSON.stringify(shared));
const copy = cloneMessage(data);
console.log(copy === data, copy["inner"] === data["inner"], Object.keys(copy).join(), Object.getPrototypeOf(copy) === Object.prototype);
function isBare(value: Record<string, unknown>): boolean {
  return Object.getPrototypeOf(value) === null;
}
const bare: Record<string, unknown> = Object.create(null);
bare["x"] = 1;
const plain: Record<string, unknown> = {};
console.log(isBare(bare), isBare(plain));
const nested = { z: 1 };
bare["o"] = nested;
const twin = cloneMessage(bare);
twin["x"] = 2;
console.log(isBare(twin), isBare(cloneMessage(plain)), bare["x"], twin["x"], twin["o"] === bare["o"], twin === bare, Object.keys(twin).join());
