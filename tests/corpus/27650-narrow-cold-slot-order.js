class Packet {
  constructor(n, o) { this.n = n; this.offset = o || 0; }
  num() { this.offset += 1; return this.n++; }
}
class ColumnDefinition {
  constructor(packet, enc) {
    this._buf = 'abcdefghijklmnopqrstuvwxyz';
    this._clientEncoding = enc;
    this._catalogLength = packet.num();
    this._catalogStart = packet.offset;
    this._schemaLength = packet.num();
    this._schemaStart = packet.offset;
    this._tableLength = packet.num();
    this._tableStart = packet.offset;
    this._orgTableLength = packet.num();
    this._orgTableStart = packet.offset;
    this._orgNameLength = packet.num();
    this._orgNameStart = packet.offset;
    this.characterSet = packet.num();
    this.encoding = 'utf8';
    this.name = 'n' + packet.num();
    this.columnLength = packet.num();
    this.columnType = packet.num();
    this.type = this.columnType;
    this.flags = packet.num();
    this.decimals = packet.num();
  }
}
const addString = function (name) {
  const cacheKey = `_${name}Value`;
  const startKey = `_${name}Start`;
  const lengthKey = `_${name}Length`;
  ColumnDefinition.prototype[cacheKey] = undefined;
  Object.defineProperty(ColumnDefinition.prototype, name, {
    get: function () {
      const cached = this[cacheKey];
      if (cached !== undefined) return cached;
      const start = this[startKey];
      const val = this._buf.slice(start, start + this[lengthKey]);
      this[cacheKey] = val;
      return val;
    },
  });
};
addString('catalog');
addString('schema');
addString('table');
addString('orgTable');
addString('orgName');
ColumnDefinition.prototype.extendedTypeName = undefined;
ColumnDefinition.prototype.extendedFormat = undefined;
const all = [];
for (let i = 0; i < 3; i++) all.push(new ColumnDefinition(new Packet(i), 'utf8'));
for (const c of all) console.log(c.catalog, c.schema, c.table, c.orgTable, c.orgName, c.name, c.flags + 1, c.columnLength, c.extendedFormat);
const one = new ColumnDefinition(new Packet(7), "utf8"); console.log(one.catalog);

// cold entries written in any order, read before and after, and a lane field that overflows with a value a lane cannot hold
const late = new ColumnDefinition(new Packet(20), 'utf8');
console.log(late.extendedTypeName, late.extendedFormat);
console.log(late.orgName, late.catalog, late.orgName, late.schema);
late.flags = 'none';
late._catalogStart = -1.5;
console.log(late.flags, late._catalogStart, late._schemaStart, late.table, late.orgTable);
late.flags = 9;
late.extendedFormat = 'json';
console.log(late.flags, late.extendedFormat, late.extendedTypeName, late.catalog);
for (const c of all) console.log(c.orgTable, c.catalog, c.extendedFormat);
// lane values a lane cannot hold (a fraction) go to the overflow array beside the cold entries
const odd = new ColumnDefinition(new Packet(5, 0.5), 'utf8');
console.log(odd._schemaStart, odd._tableStart, odd._orgNameStart, odd.catalog, odd.schema, odd.extendedFormat);
