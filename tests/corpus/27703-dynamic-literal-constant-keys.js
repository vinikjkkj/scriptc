// A dynamic literal with constant keys defines its members: integer keys first, the rest in source order, then a later
// delete and write. A computed key keeps the keyed write.
const none = JSON.parse("{}");
function make(a, b) {
  const options = { host: a, 10: "ten", port: b, 2: "two", nested: { x: a, y: [b] }, "with space": a, "é☃": b };
  return Object.assign(options, none);
}
const input = JSON.parse('{"a":"h","b":3}');
const made = make(input.a, input.b);
console.log(Object.keys(made).join(), JSON.stringify(made));
delete made.port;
made.port = 4;
made.host = "other";
console.log(JSON.stringify(made));
function wide(i) {
  const options = {
    k00: i, k01: i, k02: i, k03: i, k04: i, k05: i, k06: i, k07: i, k08: i, k09: i,
    k10: i, k11: i, k12: i, k13: i, k14: i, k15: i, k16: i, k17: i, k18: i, k19: i,
    k20: i, k21: i, k22: i, k23: i, k24: i, k25: i, k26: i, k27: i, k28: i, k29: i,
    k30: i, k31: i, k32: i, k33: i, k34: "s" + i,
  };
  return Object.assign(options, none);
}
const many = [wide(input.b), wide(input.a), wide(input.b)];
many[1].k05 = "again";
console.log(Object.keys(many[2]).length, many[1].k05, many[1].k34, Object.assign({}, many[0]).k33);
const key = "comp" + "uted";
console.log(JSON.stringify({ [key]: input.a, plain: input.b }));
