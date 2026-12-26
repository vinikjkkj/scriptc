// Object.assign onto a literal that is exactly full, repeated onto one target, and into an empty one: keys, order and
// values as Node has them.
const input = JSON.parse('{"host":"h","port":1,"user":"u","database":"d","extra":{"port":2,"sql":"q","values":[1]}}');
function options(config) {
  const made = {
    host: config.host, port: config.port, user: config.user, database: config.database,
    a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8, i: 9,
  };
  return Object.assign(made, config.extra);
}
const one = options(input);
console.log(Object.keys(one).join(), one.port, one.sql, one.values[0]);
one.late = true;
console.log(Object.keys(one).length, one.late);
const grown = options(input);
for (let i = 0; i < 60; i += 1) Object.assign(grown, JSON.parse(`{"k${i}":${i},"a":${i}}`));
console.log(Object.keys(grown).length, grown.k0, grown.k59, grown.a);
const copy = Object.assign({}, input, input.extra);
console.log(JSON.stringify(copy));
