// Probe on main: identity of a function returned through a wider return type, and a named async function expression naming itself.
function same(): () => unknown {
  const give = (): (() => unknown) => give;
  return give;
}
const g = same();
console.log("identity", g() === g);
