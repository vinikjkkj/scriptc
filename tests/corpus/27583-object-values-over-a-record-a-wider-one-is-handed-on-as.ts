// A wider record handed on where the narrow type's values are also listed: the list is typed by the narrow members, so the
// two shapes stay apart and the program builds.
interface Row { id: string }
type Full = Row & { n: number }
function stored(): Row[] {
  const full: Full[] = [{ id: 'a', n: 1 }]
  return full
}
const lit: Row = { id: 'b' }
console.log(Object.values(lit))
console.log(stored().length, stored()[0]!.id)
