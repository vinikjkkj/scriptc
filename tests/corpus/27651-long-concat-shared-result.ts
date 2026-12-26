// Equal long concatenations may share one block; values must never show it.
const piece = "(user = ? AND server = ? AND device = ?)";
const long = Array.from({ length: 60 }, () => piece).join(" OR ");
const head = "SELECT record FROM signal_session WHERE session_id = ? AND (";
function sql(table: string, tail: string): string {
  return `${head}${table} ${long}${tail}`;
}
const kept: string[] = [];
for (let i = 0; i < 50; i++) kept.push(sql("a", ")"));
console.log(kept.length, kept[0] === kept[49], kept[0]!.length, kept[49]!.slice(-20));
// appending to one holder leaves the others alone
let grown = sql("a", ")");
grown += " FOR UPDATE";
let again = sql("a", ")");
console.log(grown.length, again.length, kept[7]!.length, grown.endsWith("FOR UPDATE"), again.endsWith(")"));
// the only holder appends, then the same text is asked for again
let only = sql("b", ")");
only += " LIMIT 1";
const fresh = sql("b", ")");
console.log(only.length - fresh.length, fresh.endsWith(")"), only.endsWith("LIMIT 1"));
// same length, different bytes: at the start, in the middle, at the end
console.log(sql("c", ")").slice(55, 70), sql("d", ")").slice(55, 70), sql("a", "]").slice(-3), sql("a", ")").slice(-3));
// many distinct texts in turn (more than the ring holds), dropped and rebuilt
let sum = 0;
for (let i = 0; i < 2000; i++) {
  const s = sql(String.fromCharCode(97 + (i % 7)), ")");
  sum += s.charCodeAt(61) + s.length;
}
console.log(sum);
// an append loop over a long chain keeps growing its own text
let acc = long;
for (let i = 0; i < 200; i++) acc = `${acc}|${i % 10}`;
console.log(acc.length, acc.slice(-12));
// one length, same ends, different only in the middle of a long piece: never the same text
const pad = "x".repeat(700);
const mid = (i: number): string => `aaaaaaaaaaaaaaaa${i % 10}bbbbbbbbbbbbbbbb`;
const rows: string[] = [];
for (let i = 0; i < 30; i++) rows.push(`${pad}${mid(i)}${pad}`);
console.log(rows[0]!.slice(712, 720), rows[1]!.slice(712, 720), rows[11] === rows[1], rows[12] === rows[13], rows[29]!.length);
