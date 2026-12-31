class Conn {}
function write(c) { c.constructor.tag = 5; }
write(JSON.parse("1") === 1 ? new Conn() : {});
console.log(Conn.tag);
