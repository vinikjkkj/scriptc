const Types: any = JSON.parse('{"TINY": 1, "SHORT": 2, "LONG": 3, "FLOAT": 4, "DOUBLE": 5, "NULL": 6, "TIMESTAMP": 7, "LONGLONG": 8, "INT24": 9, "DATE": 10, "TIME": 11, "DATETIME": 12, "YEAR": 13, "NEWDATE": 14, "BIT": 16, "JSON": 245, "NEWDECIMAL": 246, "DECIMAL": 0, "BLOB": 252, "VAR_STRING": 253, "GEOMETRY": 255, "1": "TINY", "2": "SHORT", "3": "LONG", "4": "FLOAT", "5": "DOUBLE", "6": "NULL", "7": "TIMESTAMP", "8": "LONGLONG", "9": "INT24", "10": "DATE", "11": "TIME", "12": "DATETIME", "13": "YEAR", "14": "NEWDATE", "16": "BIT", "245": "JSON", "246": "NEWDECIMAL", "0": "DECIMAL", "252": "BLOB", "253": "VAR_STRING", "255": "GEOMETRY"}');

const typeNames: string[] = [];
for (const t in Types) if (typeof Types[t] === 'number') typeNames[Types[t] as number] = t as string;

class Packet {
  buffer: Buffer;
  offset: number;
  constructor(buffer: Buffer) {
    this.buffer = buffer;
    this.offset = 0;
  }
  readInt8() {
    return this.buffer[this.offset++];
  }
  readSInt32() {
    const v = this.buffer.readInt32LE(this.offset);
    this.offset += 4;
    return v;
  }
  readInt32() {
    const v = this.buffer.readUInt32LE(this.offset);
    this.offset += 4;
    return v;
  }
  readLengthCodedString(encoding: string) {
    const len = this.readInt8();
    const s = this.buffer.toString(encoding as BufferEncoding, this.offset, this.offset + len);
    this.offset += len;
    return s;
  }
  readLengthCodedBuffer() {
    const len = this.readInt8();
    const b = this.buffer.slice(this.offset, this.offset + len);
    this.offset += len;
    return b;
  }
}

class Column {
  name: string;
  table: string;
  schema: string;
  columnType: number;
  flags: number;
  characterSet: number;
  encoding: string;
  columnLength: number;
  decimals: number;
  extendedFormat?: string;
  constructor(name: string, columnType: number, flags: number, characterSet: number) {
    this.name = name;
    this.table = 'devices';
    this.schema = 'bench';
    this.columnType = columnType;
    this.flags = flags;
    this.characterSet = characterSet;
    this.encoding = 'utf8';
    this.columnLength = 255;
    this.decimals = 0;
  }
}
interface Field { type: string; name: string; buffer: () => Buffer }
type Cast = (field: Field, next: () => unknown) => unknown;
interface Options { rowsAsArray?: boolean; supportBigNumbers?: boolean; typeCast?: Cast }
interface Config { typeCast: Cast; supportBigNumbers: boolean }

function getParser(fields: Column[], config: Config) {
  function readCode(field: Column, config: Config, options: Options, fieldNum: number, packet: Packet): unknown {
    const supportBigNumbers = Boolean(options.supportBigNumbers || config.supportBigNumbers);
    const unsigned = field.flags & 32;
    if (field.extendedFormat === 'json') return packet.readLengthCodedString(field.encoding);
    switch (field.columnType as any) {
      case Types.TINY:
        return unsigned ? packet.readInt8() : packet.readInt8();
      case Types.SHORT:
        return packet.readInt8();
      case Types.LONG:
      case Types.INT24:
        return unsigned ? packet.readInt32() : packet.readSInt32();
      case Types.YEAR:
      case Types.FLOAT:
      case Types.DOUBLE:
        return packet.readInt8();
      case Types.NULL:
        return null;
      case Types.DATE:
      case Types.DATETIME:
      case Types.TIMESTAMP:
      case Types.NEWDATE:
      case Types.TIME:
      case Types.DECIMAL:
      case Types.NEWDECIMAL:
      case Types.GEOMETRY:
      case Types.JSON:
      case Types.LONGLONG:
        return supportBigNumbers ? packet.readInt32() : packet.readSInt32();
      default:
        return field.characterSet === 63 ? packet.readLengthCodedBuffer() : packet.readLengthCodedString(fields[fieldNum].encoding);
    }
  }
  return class BinaryRow {
    next(packet: Packet, fields: Column[], options: Options): Record<string, unknown> {
      packet.readInt8();
      const nullBitmapLength = Math.floor((fields.length + 7 + 2) / 8);
      const nullBitmaskBytes: number[] = new Array<number>(nullBitmapLength);
      for (let i = 0; i < nullBitmapLength; i++) nullBitmaskBytes[i] = packet.readInt8()!;
      const result: Record<string, unknown> = {};
      let currentFieldNullBit = 4;
      let nullByteIndex = 0;
      for (let i = 0; i < fields.length; i++) {
        const field = fields[i]!;
        const typeCast = options.typeCast !== undefined ? options.typeCast : config.typeCast;
        let value: unknown;
        if (nullBitmaskBytes[nullByteIndex]! & currentFieldNullBit) {
          value = null;
        } else {
          const next = () => readCode(field, config, options, i, packet);
          value =
            typeof typeCast === 'function'
              ? typeCast(
                  {
                    type: typeNames[field.columnType],
                    name: field.name,
                    buffer: function () {
                      return packet.readLengthCodedBuffer();
                    },
                  },
                  next,
                )
              : next();
        }
        result[field.name] = value;
        currentFieldNullBit *= 2;
        if (currentFieldNullBit === 0x100) {
          currentFieldNullBit = 1;
          nullByteIndex++;
        }
      }
      return result;
    }
  };
}

function typeCast(field: Field, next: () => unknown): unknown {
  if (field.type === 'BLOB' || field.type === 'LONG_BLOB' || field.type === 'MEDIUM_BLOB' || field.type === 'TINY_BLOB') {
    const buf = field.buffer();
    return buf ? new Uint8Array(buf) : null;
  }
  return next();
}

function row() {
  const parts: number[] = [0, 0];
  const str = (s: string) => {
    parts.push(s.length);
    for (let i = 0; i < s.length; i++) parts.push(s.charCodeAt(i));
  };
  str('5511999999999@s.whatsapp.net');
  str('session-bench-0001');
  parts.push(7, 0, 0, 0);
  parts.push(9, 0, 0, 0);
  parts.push(1);
  parts.push(5, 1, 0, 0);
  return Buffer.from(parts);
}

const fields = [
  new Column('user_jid', Types.VAR_STRING, 0, 45),
  new Column('session_id', Types.VAR_STRING, 0, 45),
  new Column('device_id', Types.LONG, 32, 63),
  new Column('key_index', Types.LONG, 0, 63),
  new Column('is_hosted', Types.TINY, 0, 63),
  new Column('updated_at', Types.LONGLONG, 0, 63),
];
const config = { typeCast, supportBigNumbers: false };
const Row = getParser(fields, config);
const parser = new Row();
const bytes = row();
const options: Options = {};
const t0 = Date.now();
let sum = 0;
const N = Number(process.argv[2] || 1000000);
for (let n = 0; n < N; n++) {
  const r = parser.next(new Packet(bytes), fields, options);
  sum += (r.device_id as number) + (r.key_index as number) + (r.is_hosted as number) + (r.user_jid as string).length + (r.updated_at as number);
}
console.log('sum', sum);
console.error('ms', Date.now() - t0);
