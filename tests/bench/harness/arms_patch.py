# lab/dynmysql: rowarms. arms_patch.py <arm: base|a|b|c|d> <pristine parser> <output>. Hand edits of mysql2's static binary row parser, to bound what a
# compiler could get on the row loop. A: no per-cell field object or closures (the store typeCast's decision inlined); B: options/config/Types read once
# per parser; C: row readers as direct functions over (buffer, offset); D: all three. Every replacement asserts that it matched.
import re, sys
arm, src, out = sys.argv[1:]
s = open(src, encoding='utf-8').read()
def sub(old, new, count=1):
    global s
    assert s.count(old) == count, (old, s.count(old))
    s = s.replace(old, new)
def resub(pat, new, count):
    global s
    s, n = re.subn(pat, new, s, flags=re.S)
    assert n == count if count else n > 0, (pat, n)
A = arm in ('a', 'd'); B = arm in ('b', 'd'); C = arm in ('c', 'd')
if A:
    resub(r"typeof typeCast === 'function'\s*\? typeCast\(wrapNull\(field\), \(\) => null\)\s*: null;", "null;", 1)
    resub(r"const next = \(\) => readCode\(field, config, options, i, packet\);\s*value =\s*typeof typeCast === 'function'\s*\? typeCast\(\s*\{.*?\},\s*next\s*\)\s*: next\(\);",
          "const labType = typeNames[field.columnType];\n          if (labType === 'BLOB' || labType === 'LONG_BLOB' || labType === 'MEDIUM_BLOB' || labType === 'TINY_BLOB') {\n            const buf0 = packet.readLengthCodedBuffer();\n            value = buf0 ? new Uint8Array(buf0) : null;\n          } else value = readCode(field, config, options, i, packet);", 1)
if B:
    names = sorted(set(re.findall(r"\bTypes\.([A-Z0-9_]+)\b", s)))
    head = "".join(f"  const T_{n} = Types.{n};\n" for n in names)
    head += "  const labUnsigned = FieldFlags.UNSIGNED;\n  const labBinary = Charsets.BINARY;\n"
    head += "  const labBig = Boolean(queryOptions.supportBigNumbers || config.supportBigNumbers);\n  const labBigStr = Boolean(queryOptions.bigNumberStrings || config.bigNumberStrings);\n"
    head += "  const labZone = queryOptions.timezone || config.timezone;\n  const labDates = queryOptions.dateStrings || config.dateStrings;\n"
    head += "  const labOwnCast = queryOptions.typeCast;\n  const labCast = labOwnCast !== undefined ? labOwnCast : config.typeCast;\n  const labArrays = queryOptions.rowsAsArray;\n  const labNest = queryOptions.nestTables;\n"
    s = re.sub(r"\bTypes\.([A-Z0-9_]+)\b", r"T_\1", s)
    s = s.replace("FieldFlags.UNSIGNED", "labUnsigned").replace("Charsets.BINARY", "labBinary")
    head = head.replace("= T_", "= Types.").replace("= labUnsigned;", "= FieldFlags.UNSIGNED;").replace("= labBinary;", "= Charsets.BINARY;")
    resub(r"const supportBigNumbers = Boolean\(.*?const dateStrings = options\.dateStrings \|\| config\.dateStrings;",
          "const supportBigNumbers = labBig;\n    const bigNumberStrings = labBigStr;\n    const timezone = labZone;\n    const dateStrings = labDates;", 1)
    sub("  function readCode(", head + "  function readCode(")
    resub(r"const typeCast =\s*options\.typeCast !== undefined \? options\.typeCast : config\.typeCast;", "const typeCast = labCast;", 1)
    sub("options.typeCast === false", "labOwnCast === false")
    sub("options.rowsAsArray", "labArrays", 2)
    sub("options.nestTables", "labNest", 3)
if C:
    start = s.index("  function readCode(")
    body = s[start:]
    body = body.replace("packet.readSInt64JSNumber()", "labS64()").replace("packet.readInt64JSNumber()", "labU64()")
    body = body.replace("packet.readInt8()", "labU8()").replace("packet.readSInt8()", "labI8()").replace("packet.readInt16()", "labU16()")
    body = body.replace("packet.readInt32()", "labU32()").replace("packet.readSInt32()", "labS32()")
    body = re.sub(r"packet\.readLengthCodedString\(", "labStr(packet, ", body)
    body = body.replace("packet.readLengthCodedBuffer()", "labBuf(packet)")
    body = re.sub(r"packet\s*\.\s*((?:read|parse)[A-Za-z0-9]+)\(((?:[^()]|\([^()]*\))*)\)", r"(packet.offset = labOff, labSync(packet, packet.\1(\2)))", body)
    head = """  let labB = null;
  let labOff = 0;
  function labSync(p, v) { labOff = p.offset; return v; }
  function labU8() { return labB[labOff++]; }
  function labI8() { return labB.readInt8(labOff++); }
  function labU16() { const v = labB.readUInt16LE(labOff); labOff += 2; return v; }
  function labU32() { const v = labB.readUInt32LE(labOff); labOff += 4; return v; }
  function labS32() { const v = labB.readInt32LE(labOff); labOff += 4; return v; }
  function labS64() { const w0 = labU32(); const w1 = labU32(); return w0 + 0x100000000 * (w1 | 0); }
  function labU64() { const w0 = labU32(); const w1 = labU32(); return w0 + 0x100000000 * w1; }
  function labLen(p) { const b = labB[labOff]; if (b < 251) { labOff++; return b; } p.offset = labOff; return labSync(p, p.readLengthCodedNumber()); }
  function labStr(p, encoding) {
    const len = labLen(p);
    if (len === null) return null;
    labOff += len;
    return len <= StringParser.SHORT_STRING_MAX_LENGTH ? StringParser.decodeShort(labB, encoding, labOff - len, labOff) : StringParser.decode(labB, encoding, labOff - len, labOff);
  }
  function labBuf(p) { p.offset = labOff; return labSync(p, p.readLengthCodedBuffer()); }
"""
    s = s[:start] + head + body
    resub(r"(next\(packet, fields, options\) \{\n)", r"\1      labB = packet.buffer;\n      labOff = packet.offset;\n", 1)
    sub("      return result;\n    }\n  };", "      packet.offset = labOff;\n      return result;\n    }\n  };")
    sub("const helpers = require('../helpers');", "const helpers = require('../helpers');\nconst StringParser = require('./string.js');")
open(out, 'w', encoding='utf-8').write(s)
print(f'ARM {arm}: {len(s)} bytes, readers-by-name left {len(re.findall(r"packet[.]read", s))}, per-cell next closure {s.count("const next = ()")}')
