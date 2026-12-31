/* IR validation — runs on every compile as the backstop for frontend bugs.
 * A violation is an internal compiler error (the frontend should never
 * produce invalid IR), but it still carries the user's source location:
 * an ICE that points at source is a gift to whoever debugs it.
 */
import type {
  IrClassDef,
  IrExpr,
  IrFunction,
  IrGlobal,
  IrLibFn,
  IrModule,
  IrRecordShape,
  IrRegexIntrinsicMethod,
  IrStmt,
  IrStrIntrinsicMethod,
  IrType,
  IrUnionDef,
  SrcLoc,
} from "./nodes.js";
import { isBlobArm, settleOrValuePromiseTag, arrayOf, BOOL, bytesValueType, canBoxClassIntoDyn, BYTES_U8, bytesOf, internalSlotFields, ownMaskBit, canDynCheckTo, type DynCheckMemo, canConvertToDyn, canExitIslandToType, canMarshalIntoIsland, canMarshalTypedFuncIntoIsland, CHILD_T, CHILDSTREAM_T, DGRAMSOCK_T, DV_BIG_SET_METHODS, DYN, DYN_HANDLE_KINDS, DATE_T, F64, ABORTCONTROLLER_T, ABORTSIGNAL_T, EVENT_T, FILEHANDLE_T, FSWATCHER_T, HTTP2SESSION_T, HTTP2STREAM_T, HTTPCLIENTREQ_T, HTTPREQ_T, HTTPRES_T, HEADERS_T, REQUESTINIT_T, RESPONSE_T, WEBREADER_T, WEBSTREAM_T, islandPromisePayloadTag, isJsonSafeType, isRefCounted, isDynErrorClass, isSupportedIndexValue, isSupportedMapKey, isSupportedMapValue, isSupportedWeakKey, isSupportedWeakValue, isSupportedSetElem, iterableSourceArms, isUnitType, jsOpResultKind, JSVAL, NETSERVER_T, NETSOCKET_T, PROCSTREAM_T, REF_TRUTHY_KINDS, REGEX, RUNTIME_EMITTER_CLASS, RUNTIME_ERROR_CLASSES, RUNTIME_STREAM_CLASSES, SEARCH_PARAMS_T, SECURECTX_T, SPAWNRES_T, RTCPEERCONNECTION_T, RTCDATACHANNEL_T, SQLITEDB_T, SQLITESTMT_T, STATS_T, streamDuplexWidensToWritable, STRING, SYMBOL_T, TESTCTX_T, typeEquals, typeKey, URL_T, VOID, wsGlobalPlan } from "./nodes.js";

/** Per-method signature for strIntrinsic: `argTypes` lists every argument
 * position (optional ones included); `minArgs` is how many may be omitted
 * from the end (backends fill the documented defaults). Exported for the
 * frontend's lib-boundary pass (lib-boundary.ts), which coerces or fences
 * checked-dynamic arguments against the same table the validator enforces. */
export const STR_INTRINSIC_SIGS: Record<
  IrStrIntrinsicMethod,
  { argTypes: IrType[]; minArgs: number; result: IrType }
> = {
  length: { argTypes: [], minArgs: 0, result: F64 },
  charCodeAt: { argTypes: [F64], minArgs: 1, result: F64 },
  charAt: { argTypes: [F64], minArgs: 1, result: STRING },
  indexOf: { argTypes: [STRING, F64], minArgs: 1, result: F64 },
  includes: { argTypes: [STRING, F64], minArgs: 1, result: BOOL },
  startsWith: { argTypes: [STRING, F64], minArgs: 1, result: BOOL },
  endsWith: { argTypes: [STRING], minArgs: 1, result: BOOL },
  slice: { argTypes: [F64, F64], minArgs: 0, result: STRING },
  substring: { argTypes: [F64, F64], minArgs: 1, result: STRING },
  substr: { argTypes: [F64, F64], minArgs: 1, result: STRING },
  repeat: { argTypes: [F64], minArgs: 1, result: STRING },
  trim: { argTypes: [], minArgs: 0, result: STRING },
  trimStart: { argTypes: [], minArgs: 0, result: STRING },
  trimEnd: { argTypes: [], minArgs: 0, result: STRING },
  split: { argTypes: [STRING], minArgs: 1, result: arrayOf(STRING) },
  padStart: { argTypes: [F64, STRING], minArgs: 2, result: STRING },
  padEnd: { argTypes: [F64, STRING], minArgs: 2, result: STRING },
  toLowerCase: { argTypes: [], minArgs: 0, result: STRING },
  toUpperCase: { argTypes: [], minArgs: 0, result: STRING },
  isWellFormed: { argTypes: [], minArgs: 0, result: BOOL },
  toWellFormed: { argTypes: [], minArgs: 0, result: STRING },
  localeCompare: { argTypes: [STRING], minArgs: 1, result: F64 },
  localeCompareMode: { argTypes: [STRING, F64], minArgs: 2, result: F64 },
  normalize: { argTypes: [STRING], minArgs: 1, result: STRING },
  toLocaleLowerCase: { argTypes: [STRING], minArgs: 1, result: STRING },
  toLocaleUpperCase: { argTypes: [STRING], minArgs: 1, result: STRING },
  cpAt: { argTypes: [F64], minArgs: 1, result: STRING },
};

/** Per-method signature for regexIntrinsic. test/source/flags take the
 * regex as receiver; replace/replaceAll/split take the STRING as receiver
 * with the regex as args[0] (mirroring the source syntax). All positions
 * are required — the surface has no optionals. */
export const REGEX_INTRINSIC_SIGS: Record<
  IrRegexIntrinsicMethod,
  { receiver: IrType; argTypes: IrType[]; result: IrType }
> = {
  test: { receiver: REGEX, argTypes: [STRING], result: BOOL },
  // match's result is the program-dependent `string[] | null` union —
  // VOID here is the process.envGet sentinel; the regexIntrinsic case
  // checks the union's arms.
  match: { receiver: STRING, argTypes: [REGEX], result: VOID },
  exec: { receiver: STRING, argTypes: [REGEX], result: VOID },
  lastIndex: { receiver: REGEX, argTypes: [], result: F64 },
  setLastIndex: { receiver: REGEX, argTypes: [F64], result: VOID },
  execIndexOf: { receiver: arrayOf(STRING), argTypes: [], result: F64 },
  rowAbsent: { receiver: arrayOf(STRING), argTypes: [F64], result: BOOL },
  rowDyn: { receiver: arrayOf(STRING), argTypes: [], result: DYN },
  inputOf: { receiver: arrayOf(STRING), argTypes: [], result: STRING },
  matchAll: { receiver: STRING, argTypes: [REGEX], result: arrayOf(arrayOf(STRING)) },
  matchAllInto: { receiver: STRING, argTypes: [REGEX, arrayOf(F64)], result: arrayOf(arrayOf(STRING)) },
  replaceRowsInto: { receiver: STRING, argTypes: [REGEX, arrayOf(F64)], result: arrayOf(arrayOf(STRING)) },
  search: { receiver: STRING, argTypes: [REGEX], result: F64 },
  source: { receiver: REGEX, argTypes: [], result: STRING },
  flags: { receiver: REGEX, argTypes: [], result: STRING },
  replace: { receiver: STRING, argTypes: [REGEX, STRING], result: STRING },
  replaceAll: { receiver: STRING, argTypes: [REGEX, STRING], result: STRING },
  split: { receiver: STRING, argTypes: [REGEX], result: arrayOf(STRING) },
};

const BIGINT_T: IrType = { kind: "bigint" };
const KEYOBJ_T: IrType = { kind: "keyobj" };
const HASH_T: IrType = { kind: "hash" };
const HMAC_T: IrType = { kind: "hmac" };
const CIPHER_T: IrType = { kind: "cipher" };
const DECIPHER_T: IrType = { kind: "decipher" };
const BYTES_U8_T: IrType = { kind: "bytes", elem: "u8" };

/** Closed-union signature table for `libCall` (mirrors ambient/scriptc.d.ts).
 * All argument positions are required — the surface has no optionals.
 * readFileSync's second argument is the (always-"utf8") encoding: it is
 * evaluated for JS-exact side-effect order and ignored by the runtime.
 * A `null` argument slot is program-dependent (a builtin-error receiver) —
 * the libCall case checks it specially, like process.envGet's result.
 * Exported for the frontend's lib-boundary pass (lib-boundary.ts). */
export const LIB_FN_SIGS: Record<IrLibFn, { argTypes: (IrType | null)[]; result: IrType }> = {
  "island.eval": { argTypes: [STRING], result: STRING },
  "island.import": { argTypes: [STRING, STRING, STRING], result: JSVAL },
  "island.importDyn": { argTypes: [STRING], result: JSVAL },
  // Result is the cast's mapped PROMISE target (program-dependent) —
  // checked in the libCall case, like error.new.
  "island.castFail": { argTypes: [JSVAL, STRING], result: VOID },
  "json.parse": { argTypes: [STRING], result: DYN },
  "json.parseRevive": { argTypes: [STRING, DYN], result: DYN },
  /* better-sqlite3 (scr_sqlite.c). open's three flags are the option
   * record's readonly / fileMustExist / timeout, already folded to
   * literals by the lowering — the runtime re-validates timeout because
   * a non-literal option value reaches it as a computed f64. */
  "nodeSqlite.value": { argTypes: [F64], result: DYN },
  "nodeSqlite.constructing": { argTypes: [F64], result: VOID },
  "sqlite.open": { argTypes: [STRING, BOOL, BOOL, F64], result: SQLITEDB_T },
  "sqlite.prepare": { argTypes: [SQLITEDB_T, STRING], result: SQLITESTMT_T },
  // Both answer the DATABASE (+1), because better-sqlite3's wrappers
  // return `this` and `db.exec(a).exec(b)` is a real spelling.
  "sqlite.exec": { argTypes: [SQLITEDB_T, STRING], result: SQLITEDB_T },
  "sqlite.close": { argTypes: [SQLITEDB_T], result: SQLITEDB_T },
  "sqlite.pragma": { argTypes: [SQLITEDB_T, STRING, BOOL], result: DYN },
  "sqlite.dbName": { argTypes: [SQLITEDB_T], result: STRING },
  "sqlite.dbOpen": { argTypes: [SQLITEDB_T], result: BOOL },
  "sqlite.dbReadonly": { argTypes: [SQLITEDB_T], result: BOOL },
  "sqlite.dbMemory": { argTypes: [SQLITEDB_T], result: BOOL },
  "sqlite.dbInTx": { argTypes: [SQLITEDB_T], result: BOOL },
  /* The call's ARGUMENT LIST as a checked-dynamic array: argsNew mints
   * it, one argsPush per argument written fills it, and the three
   * executors read it. See the IrLibFn comment for why the list is one
   * value and not a variadic tail — and scr_sqlite.c's argsNew for why
   * it is a DYN array and not a `dyn[]` (an array whose element is dyn
   * IS a dyn value here, with no ScrArr representation at all). */
  "sqlite.argsNew": { argTypes: [], result: DYN },
  "sqlite.argsPush": { argTypes: [DYN, DYN], result: DYN },
  /* A SPREAD argument (`stmt.run(...params)`): the source's elements each
   * become their own entry in the list, so the run-time length of the
   * spread IS the call's argument count -- which this list can carry and
   * a fixed ABI could not. The string spells the spread expression for
   * V8's nullish spread-call TypeError. */
  "sqlite.argsPushSpread": { argTypes: [DYN, DYN, STRING], result: DYN },
  "sqlite.run": { argTypes: [SQLITESTMT_T, DYN], result: DYN },
  "sqlite.get": { argTypes: [SQLITESTMT_T, DYN], result: DYN },
  "sqlite.all": { argTypes: [SQLITESTMT_T, DYN], result: DYN },
  // The four mode setters answer the SAME statement (+1), which is what
  // makes `stmt.pluck().get()` read one object.
  "sqlite.pluck": { argTypes: [SQLITESTMT_T, BOOL], result: SQLITESTMT_T },
  "sqlite.raw": { argTypes: [SQLITESTMT_T, BOOL], result: SQLITESTMT_T },
  "sqlite.expand": { argTypes: [SQLITESTMT_T, BOOL], result: SQLITESTMT_T },
  "sqlite.safeIntegers": { argTypes: [SQLITESTMT_T, BOOL], result: SQLITESTMT_T },
  "sqlite.columns": { argTypes: [SQLITESTMT_T], result: DYN },
  "sqlite.stmtSource": { argTypes: [SQLITESTMT_T], result: STRING },
  "sqlite.stmtReader": { argTypes: [SQLITESTMT_T], result: BOOL },
  "sqlite.stmtReadonly": { argTypes: [SQLITESTMT_T], result: BOOL },
  "sqlite.stmtBusy": { argTypes: [SQLITESTMT_T], result: BOOL },
  "sqlite.ctorValue": { argTypes: [], result: DYN },
  "sqlite.errorClassValue": { argTypes: [], result: DYN },
  "dyn.keySet": { argTypes: [DYN, STRING, DYN], result: VOID },
  "dyn.keySetSloppy": { argTypes: [DYN, STRING, DYN], result: VOID },
  "dyn.keySetLazy": { argTypes: [DYN, STRING, DYN, BOOL], result: VOID },
  "dyn.fnSrcIs": { argTypes: [DYN, STRING], result: BOOL },
  "dyn.isPlainData": { argTypes: [DYN, STRING], result: BOOL },
  "dyn.expandoBind": { argTypes: [DYN, STRING, DYN, DYN], result: VOID },
  "dyn.keyDelete": { argTypes: [DYN, STRING], result: BOOL },
  "dyn.keyDeleteSloppy": { argTypes: [DYN, STRING], result: BOOL },
  "dyn.proxyNew": { argTypes: [DYN, DYN, BOOL], result: DYN },
  "dyn.proxyRevocable": { argTypes: [DYN, DYN, BOOL], result: DYN },
  "dyn.reflectSet": { argTypes: [DYN, STRING, DYN], result: BOOL },
  "dyn.reflectDelete": { argTypes: [DYN, STRING], result: BOOL },
  "dyn.reflectDefine": { argTypes: [DYN, STRING, DYN], result: BOOL },
  "dyn.iterPack": { argTypes: [DYN, STRING], result: DYN },
  "dyn.arrLen": { argTypes: [DYN], result: F64 },
  "dyn.arrAt": { argTypes: [DYN, F64], result: DYN },
  "dyn.iterOpen": { argTypes: [DYN, STRING], result: DYN },
  "dyn.iterStep": { argTypes: [DYN, F64], result: BOOL },
  "dyn.aiterOpen": { argTypes: [DYN, STRING], result: DYN },
  "dyn.aiterNext": { argTypes: [DYN], result: DYN },
  "dyn.aiterStep": { argTypes: [DYN, DYN], result: BOOL },
  "dyn.aiterValue": { argTypes: [DYN], result: DYN },
  "dyn.aiterLive": { argTypes: [DYN], result: BOOL },
  "dyn.aiterClose": { argTypes: [DYN], result: DYN },
  "dyn.aiterClosed": { argTypes: [DYN, DYN], result: BOOL },
  "dyn.iterVal": { argTypes: [DYN, F64], result: DYN },
  "dyn.iterClose": { argTypes: [DYN], result: BOOL },
  "dyn.adoptPromise": { argTypes: [DYN], result: { kind: "promise", inner: DYN } },
  "dyn.isThenable": { argTypes: [DYN], result: BOOL },
  "dyn.hasKey": { argTypes: [DYN, STRING], result: BOOL },
  "dyn.invokePack": { argTypes: [DYN, DYN, STRING, STRING], result: DYN },
  "dyn.construct": { argTypes: [DYN, DYN, STRING], result: DYN },
  "dyn.reflectApply": { argTypes: [DYN, DYN, DYN], result: DYN },
  "dyn.reflectConstruct": { argTypes: [DYN, DYN], result: DYN },
  "dyn.instanceOf": { argTypes: [DYN, DYN], result: BOOL },
  "dyn.toString": { argTypes: [DYN, STRING, STRING], result: STRING },
  "dyn.toStringRange": { argTypes: [DYN, STRING, DYN, DYN, STRING], result: STRING },
  "dyn.toStringRangeDyn": { argTypes: [DYN, DYN, DYN, DYN, STRING], result: STRING },
  "buffer.fromDynEnc": { argTypes: [DYN, DYN], result: BYTES_U8 },
  "buffer.fromDyn3": { argTypes: [DYN, DYN, DYN], result: BYTES_U8 },
  "dyn.defineProps": { argTypes: [DYN, DYN], result: DYN },
  "dyn.defineProp": { argTypes: [DYN, STRING, DYN], result: DYN },
  "dyn.captureStack": { argTypes: [DYN], result: VOID },
  // The per-instance property table of a COMPILED class instance: the
  // `%props` field's ensure/define/has/get. `cls.propsDefine` takes the
  // table, the run-time key, the descriptor, whether the key names a
  // DECLARED member (the emitted %cls.haskey helper's answer) and the
  // class's display name for the refusal text.
  "cls.propsEnsure": { argTypes: [DYN], result: DYN },
  "cls.propsDefine": { argTypes: [DYN, STRING, DYN, BOOL, STRING], result: VOID },
  "cls.propsHas": { argTypes: [DYN, STRING], result: BOOL },
  "cls.propsCount": { argTypes: [DYN], result: F64 },
  "cls.propsGet": { argTypes: [DYN, STRING], result: DYN },
  "cls.propsSet": { argTypes: [DYN, STRING, DYN], result: VOID },
  "cls.propsNote": { argTypes: [DYN, STRING], result: VOID },
  "cls.propsKeys": { argTypes: [DYN], result: DYN },
  "cls.propsRead": { argTypes: [DYN, STRING], result: DYN },
  "ee.member": { argTypes: [STRING], result: DYN },
  "dyn.typeof": { argTypes: [DYN], result: STRING },
  // The JS operator conversions over dyn operands. `+` answers DYN
  // because its result kind is a runtime property of the operands
  // (either side a string makes it concatenation).
  "dyn.toNumber": { argTypes: [DYN], result: F64 },
  "dyn.numberOf": { argTypes: [DYN], result: F64 },
  "dyn.add": { argTypes: [DYN, DYN], result: DYN },
  "dyn.lt": { argTypes: [DYN, DYN], result: BOOL },
  "dyn.le": { argTypes: [DYN, DYN], result: BOOL },
  "dyn.gt": { argTypes: [DYN, DYN], result: BOOL },
  "dyn.ge": { argTypes: [DYN, DYN], result: BOOL },
  // `==` / `!=` with a number on one side: the f64 rides as a plain
  // double, so the number operand needs no dyn box.
  "dyn.looseEqNum": { argTypes: [F64, DYN], result: BOOL },
  "dyn.sinkIs": { argTypes: [DYN], result: BOOL },
  "dyn.sinkCall": { argTypes: [DYN], result: DYN },
  "dyn.sinkBail": { argTypes: [], result: DYN },
  "dyn.sinkBailed": { argTypes: [DYN], result: BOOL },
  "dyn.looseEq": { argTypes: [DYN, DYN], result: BOOL },
  "timers.setTimeout": { argTypes: [{ kind: "func", params: [], ret: VOID }, F64], result: VOID },
  "timers.setInterval": { argTypes: [{ kind: "func", params: [], ret: VOID }, F64], result: F64 },
  "timers.clearInterval": { argTypes: [F64], result: VOID },
  "timers.setTimeoutHandle": { argTypes: [{ kind: "func", params: [], ret: VOID }, F64], result: F64 },
  "timers.clearTimeout": { argTypes: [F64], result: VOID },
  "timers.unref": { argTypes: [F64], result: F64 },
  "timers.ref": { argTypes: [F64], result: F64 },
  "timers.hasRef": { argTypes: [F64], result: BOOL },
  "timers.refresh": { argTypes: [F64], result: F64 },
  "timers.setImmediate": { argTypes: [{ kind: "func", params: [], ret: VOID }], result: F64 },
  "timers.queueMicrotask": { argTypes: [{ kind: "func", params: [], ret: VOID }], result: VOID },
  "timers.queueMicrotaskDyn": { argTypes: [DYN], result: VOID },
  "timers.clearImmediate": { argTypes: [F64], result: VOID },
  "process.nextTick": { argTypes: [{ kind: "func", params: [], ret: VOID }], result: VOID },
  "process.uptime": { argTypes: [], result: F64 },
  "perf.now": { argTypes: [], result: F64 },
  "process.rss": { argTypes: [], result: F64 },
  "process.availableMemory": { argTypes: [], result: F64 },
  "process.constrainedMemory": { argTypes: [], result: F64 },
  "process.cpuUser": { argTypes: [], result: F64 },
  "process.cpuSystem": { argTypes: [], result: F64 },
  "process.cpuUserDiff": { argTypes: [F64], result: F64 },
  "process.cpuSystemDiff": { argTypes: [F64], result: F64 },
  "process.threadCpuUser": { argTypes: [], result: F64 },
  "process.threadCpuSystem": { argTypes: [], result: F64 },
  "process.threadCpuUserDiff": { argTypes: [F64], result: F64 },
  "process.threadCpuSystemDiff": { argTypes: [F64], result: F64 },
  "process.cpuPrevValidate": { argTypes: [F64, F64], result: VOID },
  "process.rusage": { argTypes: [F64], result: F64 },
  "process.activeResources": { argTypes: [], result: arrayOf(STRING) },
  "timers.immediateUnref": { argTypes: [F64], result: F64 },
  "timers.immediateRef": { argTypes: [F64], result: F64 },
  "timers.immediateHasRef": { argTypes: [F64], result: BOOL },
  "timers.clearNoop": { argTypes: [], result: VOID },
  "js.voidOperand": { argTypes: [], result: VOID },
  // Signal listeners are zero-param (the ambient shape); exit/stdin
  // callbacks carry program-dependent one-param shapes — null slots, the
  // libCall case checks them (child.onExit precedent).
  "process.onSignal": { argTypes: [F64, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "process.offSignal": { argTypes: [F64, { kind: "func", params: [], ret: VOID }], result: VOID },
  "process.onExit": { argTypes: [null, BOOL], result: VOID },
  "process.offExit": { argTypes: [null], result: VOID },
  "stdin.onData": { argTypes: [null, BOOL], result: VOID },
  "stdin.onEnd": { argTypes: [{ kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "stdin.onError": { argTypes: [null, BOOL], result: VOID },
  "stdin.nextChunk": { argTypes: [], result: { kind: "promise", inner: BYTES_U8 } },
  "fs.readFileSync": { argTypes: [STRING, STRING], result: STRING },
  "fs.readFileSyncBuf": { argTypes: [STRING], result: BYTES_U8 },
  "fs.readFileSyncDyn": { argTypes: [STRING, DYN], result: DYN },
  "fs.writeFileSync": { argTypes: [STRING, STRING], result: VOID },
  "fs.appendFileSync": { argTypes: [STRING, STRING], result: VOID },
  "fs.existsSync": { argTypes: [STRING], result: BOOL },
  "fs.mkdirSync": { argTypes: [STRING], result: VOID },
  "fs.rmSync": { argTypes: [STRING], result: VOID },
  "fs.rmdirSync": { argTypes: [STRING], result: VOID },
  "fs.readdirSync": { argTypes: [STRING], result: arrayOf(STRING) },
  // Result is the call site's Dirent record array (VOID is the
  // structure-checked sentinel, the os.networkInterfaces pattern).
  "fs.readdirTypesSync": { argTypes: [STRING], result: VOID },
  "path.join": { argTypes: [arrayOf(STRING)], result: STRING },
  "path.resolve": { argTypes: [arrayOf(STRING)], result: STRING },
  "path.normalize": { argTypes: [STRING], result: STRING },
  "path.dirname": { argTypes: [STRING], result: STRING },
  "path.basename": { argTypes: [STRING, STRING], result: STRING },
  "path.extname": { argTypes: [STRING], result: STRING },
  "path.isAbsolute": { argTypes: [STRING], result: BOOL },
  "path.relative": { argTypes: [STRING, STRING], result: STRING },
  "path.toNamespacedPath": { argTypes: [STRING], result: STRING },
  "path.win32Join": { argTypes: [arrayOf(STRING)], result: STRING },
  "path.win32Resolve": { argTypes: [arrayOf(STRING)], result: STRING },
  "path.win32Normalize": { argTypes: [STRING], result: STRING },
  "path.win32Dirname": { argTypes: [STRING], result: STRING },
  "path.win32Basename": { argTypes: [STRING, STRING], result: STRING },
  "path.win32Extname": { argTypes: [STRING], result: STRING },
  "path.win32IsAbsolute": { argTypes: [STRING], result: BOOL },
  "path.win32Relative": { argTypes: [STRING, STRING], result: STRING },
  "path.win32ToNamespacedPath": { argTypes: [STRING], result: STRING },
  "os.homedir": { argTypes: [], result: STRING },
  "os.release": { argTypes: [], result: STRING },
  "os.type": { argTypes: [], result: STRING },
  "os.totalmem": { argTypes: [], result: F64 },
  "process.umask": { argTypes: [F64], result: F64 },
  "process.chdir": { argTypes: [STRING], result: VOID },
  "process.exiting": { argTypes: [], result: BOOL },
  "net.getAutoSelTimeout": { argTypes: [], result: F64 },
  "net.setAutoSelTimeout": { argTypes: [F64], result: VOID },
  "navigator.userAgent": { argTypes: [], result: STRING },
  "navigator.platform": { argTypes: [], result: STRING },
  "navigator.hardwareConcurrency": { argTypes: [], result: F64 },
  "netaddr.isIP": { argTypes: [STRING], result: F64 },
  "netaddr.isIPv4": { argTypes: [STRING], result: BOOL },
  "netaddr.isIPv6": { argTypes: [STRING], result: BOOL },
  "fs.realpathSync": { argTypes: [STRING], result: STRING },
  "os.userName": { argTypes: [], result: STRING },
  "os.userUid": { argTypes: [], result: F64 },
  "os.userGid": { argTypes: [], result: F64 },
  "os.userShell": { argTypes: [], result: STRING },
  "os.userShellNull": { argTypes: [], result: BOOL },
  "os.userHomedir": { argTypes: [], result: STRING },
  "os.tmpdir": { argTypes: [], result: STRING },
  // Result is the call site's Dict<NetworkInterfaceInfo[]> record (VOID is
  // the dgram.address sentinel — the libCall case checks the structure).
  "os.networkInterfaces": { argTypes: [], result: VOID },
  "math.maxArr": { argTypes: [arrayOf(F64)], result: F64 },
  "math.minArr": { argTypes: [arrayOf(F64)], result: F64 },
  "math.floor": { argTypes: [F64], result: F64 },
  "math.abs": { argTypes: [F64], result: F64 },
  "math.round": { argTypes: [F64], result: F64 },
  "math.trunc": { argTypes: [F64], result: F64 },
  "math.ceil": { argTypes: [F64], result: F64 },
  "math.pow": { argTypes: [F64, F64], result: F64 },
  "math.log": { argTypes: [F64], result: F64 },
  "math.clz32": { argTypes: [F64], result: F64 },
  "math.imul": { argTypes: [F64, F64], result: F64 },
  "math.fround": { argTypes: [F64], result: F64 },
  "math.min": { argTypes: [F64, F64], result: F64 },
  "math.max": { argTypes: [F64, F64], result: F64 },
  "math.random": { argTypes: [], result: F64 },
  "num.parseInt": { argTypes: [STRING, F64], result: F64 },
  "num.parseFloat": { argTypes: [STRING], result: F64 },
  "num.fromString": { argTypes: [STRING], result: F64 },
  "num.isNaN": { argTypes: [F64], result: BOOL },
  "num.isUndef": { argTypes: [F64], result: BOOL },
  "num.canon": { argTypes: [F64], result: F64 },
  "num.undef": { argTypes: [], result: F64 },
  "str.encodeUriComponent": { argTypes: [STRING], result: STRING },
  // The base64 globals: the argument is a dyn value (WebIDL ToString
  // runs in the runtime); the zero-argument form always throws.
  "str.atob": { argTypes: [DYN], result: STRING },
  "str.btoa": { argTypes: [DYN], result: STRING },
  "str.b64Missing": { argTypes: [], result: STRING },
  "str.decodeUriComponent": { argTypes: [STRING], result: STRING },
  "str.decodeUri": { argTypes: [STRING], result: STRING },
  "str.escape": { argTypes: [STRING], result: STRING },
  "str.unescape": { argTypes: [STRING], result: STRING },
  "str.encodeUri": { argTypes: [STRING], result: STRING },
  "str.isAbsent": { argTypes: [STRING], result: BOOL },
  "bc.new": { argTypes: [DYN, F64], result: DYN },
  "bc.try": { argTypes: [DYN, DYN, DYN, DYN, DYN, DYN, DYN], result: F64 },
  "bc.keep": { argTypes: [DYN, DYN, DYN], result: VOID },
  "tsum.new": { argTypes: [F64, DYN, F64], result: DYN },
  "tsum.find": { argTypes: [DYN, DYN, F64, STRING], result: F64 },
  "tsum.addend": { argTypes: [DYN], result: F64 },
  "tsum.keep": { argTypes: [DYN, F64, DYN], result: VOID },
  "tsum.flush": { argTypes: [DYN], result: VOID },
  "tc.new": { argTypes: [F64, DYN, F64], result: DYN },
  "tc.find": { argTypes: [DYN, DYN, DYN, F64, DYN, DYN, STRING], result: F64 },
  "tc.site": { argTypes: [DYN], result: VOID },
  "tc.flush": { argTypes: [DYN], result: VOID },
  "tc.keep": { argTypes: [DYN, DYN, DYN, DYN, STRING], result: VOID },
  "cr.new": { argTypes: [F64], result: DYN },
  "cr.begin": { argTypes: [DYN], result: VOID },
  "cr.arg": { argTypes: [DYN, DYN], result: VOID },
  "cr.obj": { argTypes: [DYN, DYN], result: VOID },
  "cr.field": { argTypes: [DYN, DYN, STRING], result: VOID },
  "cr.on": { argTypes: [DYN], result: F64 },
  "cr.find": { argTypes: [DYN], result: F64 },
  "cr.hit": { argTypes: [DYN, F64], result: DYN },
  "cr.enter": { argTypes: [], result: F64 },
  "cr.leave": { argTypes: [F64], result: VOID },
  "cr.mark": { argTypes: [], result: VOID },
  "cr.audit": { argTypes: [STRING], result: VOID },
  "cr.store": { argTypes: [DYN, DYN, STRING], result: VOID },
  "cr.end": { argTypes: [DYN], result: VOID },
  "cr.check": { argTypes: [DYN, F64, DYN, STRING], result: VOID },
  "cr.door": { argTypes: [], result: VOID },
  "regexp.escape": { argTypes: [STRING], result: STRING },
  "num.toExponential": { argTypes: [F64], result: STRING },
  "num.toFixed0": { argTypes: [F64], result: STRING },
  "num.toFixed": { argTypes: [F64, F64], result: STRING },
  "num.toExponentialDigits": { argTypes: [F64, F64], result: STRING },
  "num.toPrecision": { argTypes: [F64, F64], result: STRING },
  "num.toStringRadix": { argTypes: [F64, F64], result: STRING },
  "num.sameValue": { argTypes: [F64, F64], result: BOOL },
  "intl.numFormatEnUs": { argTypes: [F64], result: STRING },
  "intl.numFormat": { argTypes: [F64, STRING, arrayOf(STRING)], result: STRING },
  "intl.numFormatBig": { argTypes: [STRING, STRING, arrayOf(STRING)], result: STRING },
  "intl.numFormatDyn": { argTypes: [F64, STRING, DYN], result: STRING },
  "intl.numFormatBigDyn": { argTypes: [STRING, STRING, DYN], result: STRING },
  "intl.defaultLocale": { argTypes: [], result: STRING },
  "sym.new": { argTypes: [STRING], result: SYMBOL_T },
  "sym.newAnon": { argTypes: [], result: SYMBOL_T },
  "sym.newTagged": { argTypes: [STRING, STRING], result: SYMBOL_T },
  "sym.newAnonTagged": { argTypes: [STRING], result: SYMBOL_T },
  "sym.for": { argTypes: [STRING], result: SYMBOL_T },
  "sym.wellKnown": { argTypes: [STRING], result: SYMBOL_T },
  // Result is the interned `string | undefined` union — the libCall case
  // checks the arms (the spawnRes.error pattern).
  "sym.keyFor": { argTypes: [SYMBOL_T], result: VOID },
  "sym.desc": { argTypes: [SYMBOL_T], result: VOID },
  "sym.toString": { argTypes: [SYMBOL_T], result: STRING },
  "sym.dynGet": { argTypes: [DYN, SYMBOL_T], result: DYN },
  "sym.dynSet": { argTypes: [DYN, SYMBOL_T, DYN], result: VOID },
  "sym.dynSetSloppy": { argTypes: [DYN, SYMBOL_T, DYN], result: VOID },
  "sym.dynDeleteSloppy": { argTypes: [DYN, SYMBOL_T], result: BOOL },
  "sym.dynAppendSyms": { argTypes: [DYN, DYN], result: DYN },
  "sym.dynTag": { argTypes: [DYN], result: DYN },
  "sym.dynGetOpt": { argTypes: [DYN, SYMBOL_T], result: DYN },
  "sym.dynGetSelf": { argTypes: [DYN, SYMBOL_T, DYN], result: DYN },
  "sym.dynSetSelf": { argTypes: [DYN, SYMBOL_T, DYN, DYN], result: VOID },
  "sym.dynSetSelfSloppy": { argTypes: [DYN, SYMBOL_T, DYN, DYN], result: VOID },
  "sym.hasAcc": { argTypes: [DYN], result: BOOL },
  "sym.isSym": { argTypes: [DYN], result: BOOL },
  "sym.anySet": { argTypes: [DYN, DYN, STRING, DYN], result: VOID },
  "sym.anySetSloppy": { argTypes: [DYN, DYN, STRING, DYN], result: VOID },
  "sym.anyDelete": { argTypes: [DYN, DYN, STRING], result: BOOL },
  "sym.anyHas": { argTypes: [DYN, DYN, STRING], result: BOOL },
  "sym.anyHasOwn": { argTypes: [DYN, DYN, STRING], result: BOOL },
  "sym.anyGetOwnDesc": { argTypes: [DYN, DYN, STRING], result: DYN },
  "sym.anyDefine": { argTypes: [DYN, DYN, STRING, DYN], result: DYN },
  "sym.dynHas": { argTypes: [DYN, SYMBOL_T], result: BOOL },
  "sym.dynHasOwn": { argTypes: [DYN, SYMBOL_T], result: BOOL },
  "sym.dynGetOwnDesc": { argTypes: [DYN, SYMBOL_T], result: DYN },
  "sym.dynDelete": { argTypes: [DYN, SYMBOL_T], result: BOOL },
  "sym.dynDefine": { argTypes: [DYN, SYMBOL_T, DYN], result: DYN },
  "sym.dynOwnKeys": { argTypes: [DYN], result: arrayOf(SYMBOL_T) },
  "sym.dynOwnEnumKeys": { argTypes: [DYN], result: arrayOf(SYMBOL_T) },
  // Function.prototype.toString of a function VALUE (any func-typed operand;
  // the arg is checked below, not by signature). Text answer: the program's
  // own source text, or the native form, from the closure's entry point.
  "fn.text": { argTypes: [], result: STRING },
  // A function-typed member read as a value: one func operand, answered at its own type (checked below).
  "fn.unbind": { argTypes: [], result: STRING },
  "url.new": { argTypes: [STRING], result: URL_T },
  "url.newRel": { argTypes: [STRING, URL_T], result: URL_T },
  "url.protocol": { argTypes: [URL_T], result: STRING },
  "url.host": { argTypes: [URL_T], result: STRING },
  "url.hostname": { argTypes: [URL_T], result: STRING },
  "url.origin": { argTypes: [URL_T], result: STRING },
  "url.pathname": { argTypes: [URL_T], result: STRING },
  "url.href": { argTypes: [URL_T], result: STRING },
  "url.fileURLToPathUrl": { argTypes: [URL_T], result: STRING },
  "url.fileURLToPathStr": { argTypes: [STRING], result: STRING },
  "url.pathToFileURL": { argTypes: [STRING], result: URL_T },
  "url.pathToFileURLWin32": { argTypes: [STRING], result: URL_T },
  "sp.new": { argTypes: [], result: SEARCH_PARAMS_T },
  "sp.parse": { argTypes: [STRING], result: SEARCH_PARAMS_T },
  "sp.copy": { argTypes: [SEARCH_PARAMS_T], result: SEARCH_PARAMS_T },
  // The pairs argument is string[][] — checked structurally below (the
  // generic array-of slot has no named constant here).
  "sp.fromPairs": { argTypes: [null], result: SEARCH_PARAMS_T },
  "sp.fromDyn": { argTypes: [DYN], result: SEARCH_PARAMS_T },
  "arr.freeze": { argTypes: [null], result: arrayOf(F64) },
  "dyn.freezeArr": { argTypes: [DYN], result: DYN },
  "arr.isFrozen": { argTypes: [null], result: BOOL },
  "arr.isFrozenNullSafe": { argTypes: [null], result: BOOL },
  "arr.frozenFail": { argTypes: [null, F64, F64, F64, F64], result: VOID },
  "sp.with": { argTypes: [SEARCH_PARAMS_T, STRING, STRING], result: SEARCH_PARAMS_T },
  "url.searchParams": { argTypes: [URL_T], result: SEARCH_PARAMS_T },
  "url.search": { argTypes: [URL_T], result: STRING },
  "url.hash": { argTypes: [URL_T], result: STRING },
  "url.port": { argTypes: [URL_T], result: STRING },
  "url.username": { argTypes: [URL_T], result: STRING },
  "url.password": { argTypes: [URL_T], result: STRING },
  "url.setProtocol": { argTypes: [URL_T, STRING], result: VOID },
  "url.setPart": { argTypes: [URL_T, F64, STRING], result: VOID },
  // Result is the interned `string | null` union — the libCall case
  // checks the arms (the spawnRes.signal pattern).
  "sp.get": { argTypes: [SEARCH_PARAMS_T, STRING], result: VOID },
  "sp.getAll": { argTypes: [SEARCH_PARAMS_T, STRING], result: arrayOf(STRING) },
  "sp.append": { argTypes: [SEARCH_PARAMS_T, STRING, STRING], result: VOID },
  "sp.set": { argTypes: [SEARCH_PARAMS_T, STRING, STRING], result: VOID },
  "sp.delete": { argTypes: [SEARCH_PARAMS_T, STRING], result: VOID },
  "sp.deleteValue": { argTypes: [SEARCH_PARAMS_T, STRING, STRING], result: VOID },
  "sp.has": { argTypes: [SEARCH_PARAMS_T, STRING], result: BOOL },
  "sp.hasValue": { argTypes: [SEARCH_PARAMS_T, STRING, STRING], result: BOOL },
  "sp.sort": { argTypes: [SEARCH_PARAMS_T], result: VOID },
  "sp.size": { argTypes: [SEARCH_PARAMS_T], result: F64 },
  "sp.toString": { argTypes: [SEARCH_PARAMS_T], result: STRING },
  "sp.keyAt": { argTypes: [SEARCH_PARAMS_T, F64], result: STRING },
  "sp.valAt": { argTypes: [SEARCH_PARAMS_T, F64], result: STRING },
  // node:querystring. qs.parse's result is the call site's ParsedUrlQuery
  // dictionary record (VOID is the networkInterfaces sentinel — the
  // libCall case checks the structure); qs.stringify's object argument
  // is a dyn value (the frontend dynFroms typed records).
  "qs.parse": { argTypes: [STRING, STRING, STRING, F64], result: VOID },
  "qs.stringify": { argTypes: [DYN, STRING, STRING], result: STRING },
  "qs.escape": { argTypes: [STRING], result: STRING },
  "qs.unescape": { argTypes: [STRING], result: STRING },
  "fs.statSync": { argTypes: [STRING], result: STATS_T },
  "fs.lstatSync": { argTypes: [STRING], result: STATS_T },
  "fs.openSync": { argTypes: [STRING, STRING], result: F64 },
  "fs.readStream": { argTypes: [STRING], result: { kind: "object", className: "%Readable" } },
  // path, flags, encoding, start, end, highWaterMark, mode, PRESENT,
  // autoClose, emitClose — one fixed shape. `present` is a bitmask of the
  // members the options literal actually wrote (1 start, 2 end, 4 hwm,
  // 8 mode, 16 flags): a value sentinel cannot carry that, because NaN
  // and "" are legal things to write and Node rejects both by name.
  "fs.readStreamOpts": {
    argTypes: [STRING, STRING, STRING, F64, F64, F64, F64, F64, BOOL, BOOL],
    result: { kind: "object", className: "%Readable" },
  },
  "fs.writeStreamOpts": {
    argTypes: [STRING, STRING, STRING, F64, F64, F64, F64, F64, BOOL, BOOL],
    result: { kind: "object", className: "%Writable" },
  },
  "fs.writeStream": { argTypes: [STRING], result: { kind: "object", className: "%Writable" } },
  "fs.readSync": { argTypes: [F64, BYTES_U8, F64, F64], result: F64 },
  // fs.watch's callback func type is program-dependent (zero params, or
  // the eventType string) — the slot pins arity and the path/receiver.
  "fs.watch": { argTypes: [STRING], result: FSWATCHER_T },
  "fs.watchCb": { argTypes: [STRING, null], result: FSWATCHER_T },
  "watcher.close": { argTypes: [FSWATCHER_T], result: VOID },
  "abort.newController": { argTypes: [], result: ABORTCONTROLLER_T },
  "abort.timeout": { argTypes: [F64], result: ABORTSIGNAL_T },
  "abort.any": { argTypes: [null], result: ABORTSIGNAL_T },
  "abort.signal": { argTypes: [ABORTCONTROLLER_T], result: ABORTSIGNAL_T },
  "abort.abort": { argTypes: [ABORTCONTROLLER_T], result: VOID },
  "abort.abortReason": { argTypes: [ABORTCONTROLLER_T, DYN], result: VOID },
  "abort.aborted": { argTypes: [ABORTSIGNAL_T], result: BOOL },
  "abort.reason": { argTypes: [ABORTSIGNAL_T], result: DYN },
  // The listener slot is the program's own () => void closure type;
  // null leaves it unchecked, exactly like fs.watchCb's callback.
  "abort.on": { argTypes: [ABORTSIGNAL_T, null, BOOL], result: VOID },
  "abort.off": { argTypes: [ABORTSIGNAL_T, null], result: VOID },
  "abort.throwIfAborted": { argTypes: [ABORTSIGNAL_T], result: VOID },
  // The Event surface (scr_event.c). onEv's listener slot is the program's
  // own (event: Event) => void closure type (null leaves it unchecked,
  // like abort.on); its last argument is Node's kResistStopPropagation.
  "abort.onEv": { argTypes: [ABORTSIGNAL_T, null, BOOL, BOOL], result: VOID },
  "evt.new": { argTypes: [STRING, BOOL, BOOL, BOOL], result: EVENT_T },
  "evt.newMissing": { argTypes: [], result: EVENT_T },
  "evt.newDyn": { argTypes: [STRING, DYN], result: EVENT_T },
  "evt.type": { argTypes: [EVENT_T], result: STRING },
  "evt.defaultPrevented": { argTypes: [EVENT_T], result: BOOL },
  "evt.cancelable": { argTypes: [EVENT_T], result: BOOL },
  "evt.bubbles": { argTypes: [EVENT_T], result: BOOL },
  "evt.composed": { argTypes: [EVENT_T], result: BOOL },
  "evt.isTrusted": { argTypes: [EVENT_T], result: BOOL },
  "evt.timeStamp": { argTypes: [EVENT_T], result: F64 },
  "evt.eventPhase": { argTypes: [EVENT_T], result: F64 },
  "evt.cancelBubble": { argTypes: [EVENT_T], result: BOOL },
  "evt.returnValue": { argTypes: [EVENT_T], result: BOOL },
  "evt.target": { argTypes: [EVENT_T], result: ABORTSIGNAL_T },
  "evt.currentTarget": { argTypes: [EVENT_T], result: ABORTSIGNAL_T },
  "evt.hasTarget": { argTypes: [EVENT_T], result: BOOL },
  "evt.hasCurrentTarget": { argTypes: [EVENT_T], result: BOOL },
  "evt.composedPath": { argTypes: [EVENT_T], result: arrayOf(ABORTSIGNAL_T) },
  "evt.preventDefault": { argTypes: [EVENT_T], result: VOID },
  "evt.stopPropagation": { argTypes: [EVENT_T], result: VOID },
  "evt.stopImmediate": { argTypes: [EVENT_T], result: VOID },
  "evt.setCancelBubble": { argTypes: [EVENT_T, BOOL], result: VOID },
  "evt.setReturnValue": { argTypes: [EVENT_T, BOOL], result: VOID },
  "evt.init": { argTypes: [EVENT_T, STRING, BOOL, BOOL], result: VOID },
  "evt.missingType": { argTypes: [], result: VOID },
  // The static fetch surface. `headers` is a flat [name, value, ...]
  // string array in every arm, built by one of the two builders below, so
  // the call itself never has to know which shape the program wrote.
  "fetch.go": { argTypes: [STRING, STRING, arrayOf(STRING)], result: { kind: "promise", inner: RESPONSE_T } },
  // The trailing BOOL is `body written as a string`: fetch derives
  // content-type text/plain;charset=UTF-8 from a string BodyInit and
  // NOTHING from a BufferSource, and that distinction cannot survive the
  // encoding to bytes on its own.
  "fetch.goBody": {
    argTypes: [STRING, STRING, arrayOf(STRING), BYTES_U8, BOOL],
    result: { kind: "promise", inner: RESPONSE_T },
  },
  "fetch.goSignal": {
    argTypes: [STRING, STRING, arrayOf(STRING), ABORTSIGNAL_T],
    result: { kind: "promise", inner: RESPONSE_T },
  },
  "fetch.goBodySignal": {
    argTypes: [STRING, STRING, arrayOf(STRING), BYTES_U8, BOOL, ABORTSIGNAL_T],
    result: { kind: "promise", inner: RESPONSE_T },
  },
  "fetch.initNew": { argTypes: [STRING, arrayOf(STRING)], result: REQUESTINIT_T },
  "fetch.initNewBody": {
    argTypes: [STRING, arrayOf(STRING), BYTES_U8, BOOL],
    result: REQUESTINIT_T,
  },
  "fetch.initNewSignal": {
    argTypes: [STRING, arrayOf(STRING), ABORTSIGNAL_T],
    result: REQUESTINIT_T,
  },
  "fetch.initNewBodySignal": {
    argTypes: [STRING, arrayOf(STRING), BYTES_U8, BOOL, ABORTSIGNAL_T],
    result: REQUESTINIT_T,
  },
  "fetch.goInit": {
    argTypes: [STRING, REQUESTINIT_T],
    result: { kind: "promise", inner: RESPONSE_T },
  },
  // `init` is `RequestInit | undefined` — a per-program union, so `null`
  // (any type) and the backends read the arm off the definition.
  "fetch.goInitOpt": {
    argTypes: [STRING, null],
    result: { kind: "promise", inner: RESPONSE_T },
  },
  // A forwarding call whose INPUT is the ambient signature's own union.
  "fetch.goUnion": { argTypes: [null], result: { kind: "promise", inner: RESPONSE_T } },
  "fetch.goUnionInit": {
    argTypes: [null, REQUESTINIT_T],
    result: { kind: "promise", inner: RESPONSE_T },
  },
  // The two arguments are the ambient signature's own unions, so their
  // arm sets vary per program: `null` is "any type", and the backends
  // read the arms off the union definition (headers.get's rule).
  "fetch.goValue": { argTypes: [null, null], result: { kind: "promise", inner: RESPONSE_T } },
  // The one WRITE in the fetch surface. Arg 1 is the program's own
  // `dispatch` closure -- a `func` whose exact IrType is per program, so
  // `null` ("any type") and the shape is proved by dispatcherCallPlan at
  // the lowering instead. Args 2 and 3 are that proof, as constants.
  // It ANSWERS the init (+1) rather than nothing, so the same row serves
  // both spellings: the literal chains it onto the value it just built,
  // and the statement `init.dispatcher = d` discards the answer. An
  // OPTIONAL dispatcher needs no row of its own -- the lowering wraps this
  // one in a ternary over the union's TAG, which is why there is no
  // truthiness test anywhere on this path.
  "fetch.initDispatch": {
    argTypes: [REQUESTINIT_T, null, F64, F64],
    result: REQUESTINIT_T,
  },
  "fetch.initDynDispatch": { argTypes: [REQUESTINIT_T, DYN], result: REQUESTINIT_T },
  "fetch.initRedirect": { argTypes: [REQUESTINIT_T, STRING], result: REQUESTINIT_T },
  "fetch.headersNorm": { argTypes: [arrayOf(STRING)], result: arrayOf(STRING) },
  "fetch.headersFromDyn": { argTypes: [DYN], result: arrayOf(STRING) },
  "resp.ok": { argTypes: [RESPONSE_T], result: BOOL },
  "resp.status": { argTypes: [RESPONSE_T], result: F64 },
  "resp.statusText": { argTypes: [RESPONSE_T], result: STRING },
  "resp.url": { argTypes: [RESPONSE_T], result: STRING },
  "resp.redirected": { argTypes: [RESPONSE_T], result: BOOL },
  "resp.bodyUsed": { argTypes: [RESPONSE_T], result: BOOL },
  "resp.headers": { argTypes: [RESPONSE_T], result: HEADERS_T },
  // `ReadableStream | null`: the headers.get sentinel, checked in the emitters.
  "resp.body": { argTypes: [RESPONSE_T], result: VOID },
  "webstream.locked": { argTypes: [WEBSTREAM_T], result: BOOL },
  "webstream.cancel": { argTypes: [WEBSTREAM_T], result: { kind: "promise", inner: VOID } },
  "webstream.getReader": { argTypes: [WEBSTREAM_T], result: WEBREADER_T },
  "webreader.read": { argTypes: [WEBREADER_T], result: { kind: "promise", inner: BYTES_U8 } },
  "webreader.releaseLock": { argTypes: [WEBREADER_T], result: VOID },
  "webreader.cancel": { argTypes: [WEBREADER_T], result: { kind: "promise", inner: VOID } },
  "webreader.closed": { argTypes: [WEBREADER_T], result: { kind: "promise", inner: VOID } },
  "resp.text": { argTypes: [RESPONSE_T], result: { kind: "promise", inner: STRING } },
  "resp.json": { argTypes: [RESPONSE_T], result: { kind: "promise", inner: DYN } },
  "resp.arrayBuffer": { argTypes: [RESPONSE_T], result: { kind: "promise", inner: BYTES_U8 } },
  "resp.bytes": { argTypes: [RESPONSE_T], result: { kind: "promise", inner: BYTES_U8 } },
  // `string | null`: the sp.get sentinel — VOID here, the union checked
  // in the libCall case the way sp.get's is.
  "headers.get": { argTypes: [HEADERS_T, STRING], result: VOID },
  "headers.has": { argTypes: [HEADERS_T, STRING], result: BOOL },
  "crypto.x509Fingerprint": { argTypes: [BYTES_U8], result: STRING },
  "crypto.x509FingerprintStr": { argTypes: [STRING], result: STRING },
  "crypto.x509ValidFrom": { argTypes: [BYTES_U8], result: STRING },
  "crypto.x509ValidFromStr": { argTypes: [STRING], result: STRING },
  "crypto.x509ValidTo": { argTypes: [BYTES_U8], result: STRING },
  "crypto.x509ValidToStr": { argTypes: [STRING], result: STRING },
  "fs.closeSync": { argTypes: [F64], result: VOID },
  "stats.isFile": { argTypes: [STATS_T], result: BOOL },
  "stats.isDirectory": { argTypes: [STATS_T], result: BOOL },
  "stats.isSymbolicLink": { argTypes: [STATS_T], result: BOOL },
  "stats.size": { argTypes: [STATS_T], result: F64 },
  "stats.mtimeMs": { argTypes: [STATS_T], result: F64 },
  "stats.mode": { argTypes: [STATS_T], result: F64 },
  "stats.field": { argTypes: [STATS_T, F64], result: F64 },
  "stats.date": { argTypes: [STATS_T, F64], result: DATE_T },
  "stats.isType": { argTypes: [STATS_T, F64], result: BOOL },
  // The wider sync fs slice (unlink/chmod/chown/copyfile and the
  // mode-carrying write/mkdir forms).
  "fs.unlinkSync": { argTypes: [STRING], result: VOID },
  "fs.renameSync": { argTypes: [STRING, STRING], result: VOID },
  "fs.chmodSync": { argTypes: [STRING, F64], result: VOID },
  "fs.chownSync": { argTypes: [STRING, F64, F64], result: VOID },
  "fs.copyFileSync": { argTypes: [STRING, STRING], result: VOID },
  "fs.writeFileModeSync": { argTypes: [STRING, STRING, F64], result: VOID },
  "fs.mkdirModeSync": { argTypes: [STRING, F64], result: VOID },
  "fs.mkdirRecursiveModeSync": { argTypes: [STRING, F64], result: VOID },
  // Atomics.wait over an Int32Array — the synchronous-sleep idiom.
  "atomics.wait": { argTypes: [bytesOf("i32"), F64, F64, F64], result: STRING },
  "cp.spawnSync": { argTypes: [STRING, arrayOf(STRING)], result: SPAWNRES_T },
  // spawnSync's options form: timeout, killSignal name ("" = SIGTERM),
  // and the three stdio modes.
  "cp.spawnSyncOpts": {
    argTypes: [STRING, arrayOf(STRING), F64, STRING, F64, F64, F64],
    result: SPAWNRES_T,
  },
  "cp.spawnSyncStdioStr": {
    argTypes: [STRING, arrayOf(STRING), F64, STRING, STRING],
    result: SPAWNRES_T,
  },
  // node:net (scr_net.c). Listener slots are program-dependent closures —
  // null slots, checked in the libCall case (the child.onExit precedent);
  // the zero-param callbacks pin the exact func type here. The trailing
  // BOOL on registrations is the once flag.
  "net.createServer": { argTypes: [], result: NETSERVER_T },
  "net.createServerCb": { argTypes: [null], result: NETSERVER_T },
  "net.listen": { argTypes: [NETSERVER_T, F64], result: VOID },
  "net.listenCb": { argTypes: [NETSERVER_T, F64, { kind: "func", params: [], ret: VOID }], result: VOID },
  "net.listenOpts": { argTypes: [NETSERVER_T, F64, STRING, BOOL], result: VOID },
  "net.listenNode": { argTypes: [NETSERVER_T, DYN, DYN, DYN, DYN], result: VOID },
  // The callback slot is a zero-param void closure OR its
  // `(() => void) | undefined` optional-binding union (checked specially).
  "net.listenOptsCb": { argTypes: [NETSERVER_T, F64, STRING, BOOL, null], result: VOID },
  "net.serverPort": { argTypes: [NETSERVER_T], result: F64 },
  // net.serverAddress's record result is shape-checked in the libCall case
  // (the dgram.address sentinel pattern).
  "net.serverAddress": { argTypes: [NETSERVER_T], result: VOID },
  "net.serverListening": { argTypes: [NETSERVER_T], result: BOOL },
  "net.serverClose": { argTypes: [NETSERVER_T], result: VOID },
  "net.serverCloseCb": { argTypes: [NETSERVER_T, { kind: "func", params: [], ret: VOID }], result: VOID },
  "net.serverOnError": { argTypes: [NETSERVER_T, null, BOOL], result: VOID },
  "net.serverOnClose": { argTypes: [NETSERVER_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "net.serverOnConnection": { argTypes: [NETSERVER_T, null, BOOL], result: VOID },
  "net.serverOnSecureConnection": { argTypes: [NETSERVER_T, null, BOOL], result: VOID },
  "net.connect": { argTypes: [F64, STRING], result: NETSOCKET_T },
  "net.connectAttempt": { argTypes: [F64, STRING, DYN], result: NETSOCKET_T },
  "net.connectTimed": { argTypes: [F64, STRING, F64], result: NETSOCKET_T },
  "net.connectTimedCb": { argTypes: [F64, STRING, F64, { kind: "func", params: [], ret: VOID }], result: NETSOCKET_T },
  "net.connectDyn": { argTypes: [DYN, DYN, DYN], result: NETSOCKET_T },
  "net.sockConnectAny": { argTypes: [NETSOCKET_T, DYN, DYN, DYN], result: NETSOCKET_T },
  "net.connectCb": { argTypes: [F64, STRING, { kind: "func", params: [], ret: VOID }], result: NETSOCKET_T },
  // The lookup's exact func shape is program data (its answer callback's
  // union/record types) — checked specially in the libCall case.
  "net.connectLookup": { argTypes: [F64, STRING, null], result: NETSOCKET_T },
  "net.sockWrite": { argTypes: [NETSOCKET_T, STRING], result: VOID },
  "net.sockWriteBytes": { argTypes: [NETSOCKET_T, BYTES_U8], result: VOID },
  "net.sockEnd": { argTypes: [NETSOCKET_T], result: VOID },
  "net.sockEndStr": { argTypes: [NETSOCKET_T, STRING], result: VOID },
  "net.sockEndBytes": { argTypes: [NETSOCKET_T, BYTES_U8], result: VOID },
  "net.sockWriteDyn": { argTypes: [NETSOCKET_T, DYN], result: VOID },
  "net.sockEndDyn": { argTypes: [NETSOCKET_T, DYN], result: VOID },
  "net.sockDestroy": { argTypes: [NETSOCKET_T], result: VOID },
  "net.sockDestroyErr": { argTypes: [NETSOCKET_T, DYN], result: VOID },
  "net.sockPipe": { argTypes: [NETSOCKET_T, NETSOCKET_T], result: VOID },
  "net.sockPipeRes": { argTypes: [NETSOCKET_T, HTTPRES_T], result: VOID },
  "net.sockOnData": { argTypes: [NETSOCKET_T, null, BOOL], result: VOID },
  "net.sockOnEnd": { argTypes: [NETSOCKET_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "net.sockOnClose": { argTypes: [NETSOCKET_T, null, BOOL], result: VOID },
  "net.sockOnError": { argTypes: [NETSOCKET_T, null, BOOL], result: VOID },
  "net.sockOnConnect": { argTypes: [NETSOCKET_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  // node:dgram + node:dns (scr_dgram.c). The message/error listeners and
  // dns.lookup's callback are program-dependent closures (null slots,
  // checked in the libCall case); dgram.address's record result is
  // program-dependent too (VOID here is the envGet sentinel — the libCall
  // case checks the {address, family, port} shape).
  "dgram.createSocket": { argTypes: [BOOL], result: DGRAMSOCK_T },
  "dgram.bind": { argTypes: [DGRAMSOCK_T, F64, STRING], result: VOID },
  "dgram.bindCb": { argTypes: [DGRAMSOCK_T, F64, STRING, { kind: "func", params: [], ret: VOID }], result: VOID },
  "dgram.connect": { argTypes: [DGRAMSOCK_T, F64, STRING], result: VOID },
  "dgram.connectCb": { argTypes: [DGRAMSOCK_T, F64, STRING, { kind: "func", params: [], ret: VOID }], result: VOID },
  "dgram.sendStr": { argTypes: [DGRAMSOCK_T, STRING, F64, STRING], result: VOID },
  "dgram.sendBytes": { argTypes: [DGRAMSOCK_T, BYTES_U8, F64, STRING], result: VOID },
  "dgram.sendConnStr": { argTypes: [DGRAMSOCK_T, STRING], result: VOID },
  "dgram.sendConnBytes": { argTypes: [DGRAMSOCK_T, BYTES_U8], result: VOID },
  "dgram.sendDyn": { argTypes: [DGRAMSOCK_T, DYN, DYN, DYN, DYN, DYN, DYN], result: VOID },
  "wrtc.newPeer": { argTypes: [], result: RTCPEERCONNECTION_T },
  "wrtc.pcSignalingState": { argTypes: [RTCPEERCONNECTION_T], result: STRING },
  "wrtc.pcIceConnectionState": { argTypes: [RTCPEERCONNECTION_T], result: STRING },
  "wrtc.pcIceGatheringState": { argTypes: [RTCPEERCONNECTION_T], result: STRING },
  "wrtc.pcConnectionState": { argTypes: [RTCPEERCONNECTION_T], result: STRING },
  "wrtc.pcClose": { argTypes: [RTCPEERCONNECTION_T], result: VOID },
  "wrtc.pcCreateDataChannel": { argTypes: [RTCPEERCONNECTION_T, STRING, BOOL], result: RTCDATACHANNEL_T },
  "wrtc.dcLabel": { argTypes: [RTCDATACHANNEL_T], result: STRING },
  "wrtc.dcProtocol": { argTypes: [RTCDATACHANNEL_T], result: STRING },
  "wrtc.dcOrdered": { argTypes: [RTCDATACHANNEL_T], result: BOOL },
  "wrtc.dcReadyState": { argTypes: [RTCDATACHANNEL_T], result: STRING },
  "wrtc.dcBinaryType": { argTypes: [RTCDATACHANNEL_T], result: STRING },
  "wrtc.dcBufferedAmount": { argTypes: [RTCDATACHANNEL_T], result: F64 },
  "wrtc.dcSetBinaryType": { argTypes: [RTCDATACHANNEL_T, STRING], result: VOID },
  "wrtc.dcClose": { argTypes: [RTCDATACHANNEL_T], result: VOID },
  "wrtc.pcCreateOffer": { argTypes: [RTCPEERCONNECTION_T], result: STRING },
  /* Both answer an ALREADY-SETTLED promise rather than throwing: node's
   * setLocalDescription/setRemoteDescription REJECT on a bad description,
   * and scr_promise_settled_void moves a pending throw in as the
   * rejection. So neither is in MAY_THROW_LIB_FNS. */
  "wrtc.pcSetLocalDesc": { argTypes: [RTCPEERCONNECTION_T, STRING], result: { kind: "promise", inner: VOID } },
  "wrtc.pcSetRemoteDesc": { argTypes: [RTCPEERCONNECTION_T, STRING, STRING], result: { kind: "promise", inner: VOID } },
  /* The four on*statechange handlers take no arguments (the DOM event
   * object is never read by zapo and has no representation), so their
   * shape is pinned right here rather than in the program-dependent
   * block below. */
  "wrtc.pcOnIceConnectionStateChange": { argTypes: [RTCPEERCONNECTION_T, { kind: "func", params: [], ret: VOID }], result: VOID },
  "wrtc.pcOnIceGatheringStateChange": { argTypes: [RTCPEERCONNECTION_T, { kind: "func", params: [], ret: VOID }], result: VOID },
  "wrtc.pcOnSignalingStateChange": { argTypes: [RTCPEERCONNECTION_T, { kind: "func", params: [], ret: VOID }], result: VOID },
  "wrtc.pcOnConnectionStateChange": { argTypes: [RTCPEERCONNECTION_T, { kind: "func", params: [], ret: VOID }], result: VOID },
  "wrtc.dcOnOpen": { argTypes: [RTCDATACHANNEL_T, { kind: "func", params: [], ret: VOID }], result: VOID },
  "wrtc.dcOnClose": { argTypes: [RTCDATACHANNEL_T, { kind: "func", params: [], ret: VOID }], result: VOID },
  "wrtc.dcOnError": { argTypes: [RTCDATACHANNEL_T, { kind: "func", params: [], ret: VOID }], result: VOID },
  /* Program-dependent, the dgram.onMessage shape: null here and the
   * callback's own shape checked in the listener block below. */
  "wrtc.dcOnMessage": { argTypes: [RTCDATACHANNEL_T, null], result: VOID },
  "wrtc.dcSendStr": { argTypes: [RTCDATACHANNEL_T, STRING], result: VOID },
  "wrtc.dcSendBytes": { argTypes: [RTCDATACHANNEL_T, BYTES_U8], result: VOID },
  "dgram.address": { argTypes: [DGRAMSOCK_T], result: VOID },
  "dgram.close": { argTypes: [DGRAMSOCK_T], result: VOID },
  "dgram.closeCb": { argTypes: [DGRAMSOCK_T, { kind: "func", params: [], ret: VOID }], result: VOID },
  "dgram.unref": { argTypes: [DGRAMSOCK_T], result: VOID },
  "dgram.ref": { argTypes: [DGRAMSOCK_T], result: VOID },
  "dgram.onMessage": { argTypes: [DGRAMSOCK_T, null, BOOL], result: VOID },
  "dgram.onError": { argTypes: [DGRAMSOCK_T, null, BOOL], result: VOID },
  "dgram.onListening": { argTypes: [DGRAMSOCK_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "dgram.onClose": { argTypes: [DGRAMSOCK_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "dgram.onConnect": { argTypes: [DGRAMSOCK_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "dns.lookup": { argTypes: [STRING, F64, null], result: VOID },
  "dns.resolveSrvFnValue": { argTypes: [], result: DYN },
  "dns.setServersFnValue": { argTypes: [], result: DYN },
  "dns.getServersFnValue": { argTypes: [], result: DYN },
  "dns.lookupFnValue": { argTypes: [], result: DYN },
  "dns.resolverCtorFnValue": { argTypes: [], result: DYN },
  "fs.statCb": { argTypes: [STRING, null], result: VOID },
  // node:test (scr_test.c). Bodies are program-dependent closures (0 or
  // 1 testCtx param, void or Promise<void> result — the spoke pinned the
  // shape): null slots. sub's result is the settled Promise<void> the
  // await consumes.
  "test.register": { argTypes: [STRING, F64, STRING, null, F64, STRING], result: VOID },
  "test.registerEmpty": { argTypes: [STRING, F64, STRING, F64, STRING], result: VOID },
  "test.suite": { argTypes: [STRING, F64, STRING, { kind: "func", params: [], ret: VOID }, STRING], result: VOID },
  "test.hook": { argTypes: [F64, null, F64], result: VOID },
  "test.sub": { argTypes: [TESTCTX_T, STRING, F64, STRING, null, F64, STRING], result: { kind: "promise", inner: VOID } },
  "test.subEmpty": { argTypes: [TESTCTX_T, STRING, F64, STRING, STRING], result: VOID },
  "test.ctxSkip": { argTypes: [TESTCTX_T, STRING], result: VOID },
  "test.ctxTodo": { argTypes: [TESTCTX_T, STRING], result: VOID },
  "test.ctxDiagnostic": { argTypes: [TESTCTX_T, STRING], result: VOID },
  "test.ctxName": { argTypes: [TESTCTX_T], result: STRING },
  // node:http (scr_http.c over scr_net.c). The handler and the data
  // listeners are program-dependent closures (null slots, checked in the
  // libCall case); reqHeader's result is the interned string|undefined
  // union, checked like process.envGet.
  "http.createServer": { argTypes: [null], result: NETSERVER_T },
  "http.createServerEmpty": { argTypes: [], result: NETSERVER_T },
  "http.serverJoinDupHeaders": { argTypes: [NETSERVER_T], result: VOID },
  "http.serverSetTimeouts": { argTypes: [NETSERVER_T, F64, F64, F64, F64], result: VOID },
  "net.serverOnListening": { argTypes: [NETSERVER_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "http.resStatusGet": { argTypes: [HTTPRES_T], result: F64 },
  "http.resStatusSet": { argTypes: [HTTPRES_T, F64], result: VOID },
  "http.resStatusMsgGet": { argTypes: [HTTPRES_T], result: STRING },
  "http.resStatusMsgSet": { argTypes: [HTTPRES_T, STRING], result: VOID },
  // resGetHeader answers the interned `string | undefined` union — the
  // reqHeader/envGet sentinel pattern (VOID here, checked specially).
  "http.resGetHeader": { argTypes: [HTTPRES_T, STRING], result: VOID },
  "http.resHasHeader": { argTypes: [HTTPRES_T, STRING], result: BOOL },
  "http.resRemoveHeader": { argTypes: [HTTPRES_T, STRING], result: VOID },
  "http.resOnFinish": { argTypes: [HTTPRES_T, { kind: "func", params: [], ret: VOID }], result: VOID },
  "http.reqUrl": { argTypes: [HTTPREQ_T], result: STRING },
  "http.reqMethod": { argTypes: [HTTPREQ_T], result: STRING },
  "http.reqHeader": { argTypes: [HTTPREQ_T, STRING], result: VOID },
  "http.reqOnData": { argTypes: [HTTPREQ_T, null, BOOL], result: VOID },
  "http.reqOnEnd": { argTypes: [HTTPREQ_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "http.resSetHeader": { argTypes: [HTTPRES_T, STRING, STRING], result: VOID },
  "http.resWriteHead": { argTypes: [HTTPRES_T, F64], result: VOID },
  "http.resWriteHeadN": { argTypes: [HTTPRES_T, F64, arrayOf(STRING), arrayOf(STRING)], result: VOID },
  "http.resWrite": { argTypes: [HTTPRES_T, STRING], result: VOID },
  "http.resWriteBytes": { argTypes: [HTTPRES_T, BYTES_U8], result: VOID },
  "http.resEnd": { argTypes: [HTTPRES_T], result: VOID },
  "http.resEndStr": { argTypes: [HTTPRES_T, STRING], result: VOID },
  "http.resEndBytes": { argTypes: [HTTPRES_T, BYTES_U8], result: VOID },
  "http.resWriteDyn": { argTypes: [HTTPRES_T, DYN], result: VOID },
  "http.resEndDyn": { argTypes: [HTTPRES_T, DYN], result: VOID },
  "http.resHeadersSent": { argTypes: [HTTPRES_T], result: BOOL },
  // The member follow-ups: reqStatusCode's `number | undefined` and
  // sockRemoteAddress's `string | undefined` results are shape-checked in
  // the special cases below (like reqHeader/columns).
  "http.reqStatusCode": { argTypes: [HTTPREQ_T], result: VOID },
  // reqStatusMessage's `string | undefined` is program-interned like
  // reqHeader's (the VOID here is the envGet sentinel).
  "http.reqStatusMessage": { argTypes: [HTTPREQ_T], result: VOID },
  "http.reqRawHeaders": { argTypes: [HTTPREQ_T], result: arrayOf(STRING) },
  "http.reqHeaderPairs": { argTypes: [HTTPREQ_T], result: arrayOf(STRING) },
  "net.sockDestroyed": { argTypes: [NETSOCKET_T], result: BOOL },
  "net.sockWritable": { argTypes: [NETSOCKET_T], result: BOOL },
  // The 'upgrade' registrations: the callback shapes are program-typed
  // ((req, socket, head) and shorter prefixes — the libCall case checks).
  "http.serverOnUpgrade": { argTypes: [NETSERVER_T, null, BOOL], result: VOID },
  "http.serverOnConnect": { argTypes: [NETSERVER_T, null, BOOL], result: VOID },
  "http.clientOnUpgrade": { argTypes: [HTTPCLIENTREQ_T, null, BOOL], result: VOID },
  "http.reqSocket": { argTypes: [HTTPREQ_T], result: NETSOCKET_T },
  "http.reqBodyStream": { argTypes: [HTTPREQ_T], result: { kind: "object", className: "%Readable" } },
  "http.reqPipeRes": { argTypes: [HTTPREQ_T, HTTPRES_T], result: VOID },
  "http.reqPipeClient": { argTypes: [HTTPREQ_T, HTTPCLIENTREQ_T], result: VOID },
  "http.reqPipeSock": { argTypes: [HTTPREQ_T, NETSOCKET_T], result: VOID },
  "http.reqResume": { argTypes: [HTTPREQ_T], result: VOID },
  "http.reqDestroy": { argTypes: [HTTPREQ_T], result: VOID },
  "http.reqDestroyErr": { argTypes: [HTTPREQ_T, null], result: VOID },
  "http.reqDestroyDyn": { argTypes: [HTTPREQ_T, DYN], result: VOID },
  "http.reqOnError": { argTypes: [HTTPREQ_T, null, BOOL], result: VOID },
  "http.reqOnClose": { argTypes: [HTTPREQ_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "http.reqOnAborted": { argTypes: [HTTPREQ_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "http.reqHttpVersion": { argTypes: [HTTPREQ_T], result: STRING },
  "http.reqHttpVersionMajor": { argTypes: [HTTPREQ_T], result: F64 },
  "http.reqHttpVersionMinor": { argTypes: [HTTPREQ_T], result: F64 },
  "http.reqAborted": { argTypes: [HTTPREQ_T], result: BOOL },
  "http.reqComplete": { argTypes: [HTTPREQ_T], result: BOOL },
  "http.resDestroy": { argTypes: [HTTPRES_T], result: VOID },
  "http.resDestroyErr": { argTypes: [HTTPRES_T, null], result: VOID },
  "http.resOnClose": { argTypes: [HTTPRES_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "http.resWriteHeadPairs": { argTypes: [HTTPRES_T, F64, arrayOf(STRING)], result: VOID },
  "http.resWriteHeadDyn": { argTypes: [HTTPRES_T, F64, DYN], result: VOID },
  "net.sockSetTimeout": { argTypes: [NETSOCKET_T, F64], result: NETSOCKET_T },
  "net.sockSetTimeoutOn": { argTypes: [NETSOCKET_T, F64, { kind: "func", params: [], ret: VOID }], result: NETSOCKET_T },
  "net.sockSetEncoding": { argTypes: [NETSOCKET_T, STRING], result: VOID },
  "http.reqSetEncoding": { argTypes: [HTTPREQ_T, STRING], result: VOID },
  "net.sockOnTimeout": { argTypes: [NETSOCKET_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "net.sockRemoteAddress": { argTypes: [NETSOCKET_T], result: VOID },
  "net.sockEncrypted": { argTypes: [NETSOCKET_T], result: VOID },
  // node:http, the client slice. The response callback shapes are
  // program-dependent (checked below); header pairs arrive flat.
  "http.request": { argTypes: [STRING, F64, STRING, STRING, F64, arrayOf(STRING), BOOL], result: HTTPCLIENTREQ_T },
  "http.requestCb": { argTypes: [STRING, F64, STRING, STRING, F64, arrayOf(STRING), BOOL, null], result: HTTPCLIENTREQ_T },
  "http.agentNew": { argTypes: [BOOL, BOOL, F64, F64, F64, F64, F64], result: DYN },
  "http.requestAgent": { argTypes: [STRING, F64, STRING, STRING, F64, arrayOf(STRING), BOOL, DYN], result: HTTPCLIENTREQ_T },
  "http.requestAgentCb": { argTypes: [STRING, F64, STRING, STRING, F64, arrayOf(STRING), BOOL, DYN, null], result: HTTPCLIENTREQ_T },
  "http.requestUrl": { argTypes: [STRING, STRING, BOOL], result: HTTPCLIENTREQ_T },
  "http.requestUrlCb": { argTypes: [STRING, STRING, BOOL, null], result: HTTPCLIENTREQ_T },
  "http.requestOpts": { argTypes: [DYN, BOOL, BOOL], result: HTTPCLIENTREQ_T },
  "http.requestOptsCb": { argTypes: [DYN, BOOL, BOOL, null], result: HTTPCLIENTREQ_T },
  // (secure, input, options, callback, autoEnd, both protocols may dial)
  "http.requestAny": { argTypes: [BOOL, DYN, DYN, DYN, BOOL, BOOL], result: HTTPCLIENTREQ_T },
  "https.requestOpts": { argTypes: [DYN, BOOL, BOOL], result: HTTPCLIENTREQ_T },
  "https.requestOptsCb": { argTypes: [DYN, BOOL, BOOL, null], result: HTTPCLIENTREQ_T },
  // request(url, options[, cb]) — the URL row plus the option slots the
  // middle argument fills (timeout, headers).
  "http.requestUrlOpts": { argTypes: [STRING, STRING, F64, arrayOf(STRING), BOOL], result: HTTPCLIENTREQ_T },
  "http.requestUrlAgent": { argTypes: [STRING, STRING, F64, arrayOf(STRING), BOOL, DYN], result: HTTPCLIENTREQ_T },
  "http.requestUrlAgentCb": { argTypes: [STRING, STRING, F64, arrayOf(STRING), BOOL, DYN, null], result: HTTPCLIENTREQ_T },
  "http.requestUrlOptsCb": { argTypes: [STRING, STRING, F64, arrayOf(STRING), BOOL, null], result: HTTPCLIENTREQ_T },
  // The `signal` option. Signal FIRST: the emitters evaluate a libCall's
  // arguments left to right, so putting it there keeps every option value
  // evaluating before the request row it wraps actually dials — the order
  // Node's caller has, since the options record is built first. The result
  // is the request argument itself, +1.
  "http.clientSignal": { argTypes: [ABORTSIGNAL_T, HTTPCLIENTREQ_T], result: HTTPCLIENTREQ_T },
  "http.agentLike": { argTypes: [DYN, DYN, STRING], result: DYN },
  "http.clientEvents": { argTypes: [HTTPCLIENTREQ_T], result: DYN },
  "http.clientOnSocket": { argTypes: [HTTPCLIENTREQ_T, null, BOOL], result: VOID },
  "http.clientAssignSocket": { argTypes: [HTTPCLIENTREQ_T, NETSOCKET_T], result: VOID },
  "net.sockOnReadable": { argTypes: [NETSOCKET_T, null, BOOL], result: VOID },
  // sockRead's result is the interned `Buffer | null` union — checked
  // specially below (the reqHeader/envGet pattern; VOID here is a
  // placeholder the special case overrides).
  "net.sockRead": { argTypes: [NETSOCKET_T, F64], result: VOID },
  "net.sockUnshift": { argTypes: [NETSOCKET_T, BYTES_U8], result: VOID },
  "net.sockPause": { argTypes: [NETSOCKET_T], result: NETSOCKET_T },
  "net.sockResume": { argTypes: [NETSOCKET_T], result: NETSOCKET_T },
  "net.sockSetNoDelay": { argTypes: [NETSOCKET_T, BOOL], result: NETSOCKET_T },
  "net.sockNew": { argTypes: [], result: NETSOCKET_T },
  "net.sockOption": { argTypes: [NETSOCKET_T, F64, F64], result: NETSOCKET_T },
  "net.blockListNew": { argTypes: [], result: DYN },
  "net.isBlockList": { argTypes: [DYN], result: BOOL },
  "net.sockBlockList": { argTypes: [NETSOCKET_T, DYN], result: NETSOCKET_T },
  "net.serverBlockList": { argTypes: [NETSERVER_T, DYN], result: NETSERVER_T },
  "net.sockSetSide": { argTypes: [NETSOCKET_T, F64, BOOL], result: VOID },
  "net.sockConnect": { argTypes: [NETSOCKET_T, F64, STRING], result: NETSOCKET_T },
  "net.sockConnectCb": { argTypes: [NETSOCKET_T, F64, STRING, { kind: "func", params: [], ret: VOID }], result: NETSOCKET_T },
  "net.sockSetKeepAlive": { argTypes: [NETSOCKET_T, BOOL, F64], result: NETSOCKET_T },
  "net.sockRef": { argTypes: [NETSOCKET_T], result: NETSOCKET_T },
  "net.sockUnref": { argTypes: [NETSOCKET_T], result: NETSOCKET_T },
  "net.serverRef": { argTypes: [NETSERVER_T], result: NETSERVER_T },
  "net.serverSetTimeout": { argTypes: [NETSERVER_T, F64], result: NETSERVER_T },
  "net.serverSetTimeoutOn": { argTypes: [NETSERVER_T, F64, { kind: "func", params: [], ret: VOID }], result: NETSERVER_T },
  "net.serverTimeoutGet": { argTypes: [NETSERVER_T], result: F64 },
  "http.serverKeepAlive": { argTypes: [NETSERVER_T, F64], result: NETSERVER_T },
  "net.serverKeepAliveSet": { argTypes: [NETSERVER_T, F64], result: NETSERVER_T },
  "net.serverKeepAliveGet": { argTypes: [NETSERVER_T], result: F64 },
  "net.serverUnref": { argTypes: [NETSERVER_T], result: NETSERVER_T },
  "net.sockDestroySoon": { argTypes: [NETSOCKET_T], result: VOID },
  "net.sockBytesWritten": { argTypes: [NETSOCKET_T], result: F64 },
  "net.sockReadable": { argTypes: [NETSOCKET_T], result: BOOL },
  "net.sockOnFinish": { argTypes: [NETSOCKET_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "net.serverEmitConnection": { argTypes: [NETSERVER_T, NETSOCKET_T], result: VOID },
  // tls/https: cert/key/ca PEM arguments are strings OR Buffers (null =
  // both accepted; the emitter passes data+len either way).
  "tls.createServer": { argTypes: [null, null], result: NETSERVER_T },
  "tls.createServerCb": { argTypes: [null, null, null], result: NETSERVER_T },
  // The runtime options records (divergence 66's stance): a dyn options
  // value whose members read at runtime; pemDyn extracts a runtime-valued
  // cert/key member (arg 1 is the precomposed fence label).
  "tls.pemDyn": { argTypes: [DYN, STRING], result: BYTES_U8 },
  "tls.createServerDyn": { argTypes: [DYN], result: NETSERVER_T },
  "tls.createServerDynCb": { argTypes: [DYN, null], result: NETSERVER_T },
  "https.createServerDyn": { argTypes: [DYN], result: NETSERVER_T },
  "https.createServerDynCb": { argTypes: [DYN, null], result: NETSERVER_T },
  "http2.createSecureServerReq": { argTypes: [null, null, null], result: NETSERVER_T },
  "http2.createSecureServerH2Req": { argTypes: [null, null, null], result: NETSERVER_T },
  "http2.createSecureServerDyn": { argTypes: [DYN], result: NETSERVER_T },
  "http2.createSecureServerDynCb": { argTypes: [DYN, null], result: NETSERVER_T },
  // tls.connect(port, host, opts[, cb]) — port -1 / host "" read the
  // options record; the callback fires post-handshake (secureConnect).
  "tls.connect": { argTypes: [F64, STRING, DYN], result: NETSOCKET_T },
  "tls.connectCb": { argTypes: [F64, STRING, DYN, null], result: NETSOCKET_T },
  // The TLSSocket member surface (authError's `string | null` union is
  // shape-checked in the special cases below — the reqHeader pattern).
  "tls.sockAuthorized": { argTypes: [NETSOCKET_T], result: BOOL },
  "tls.sockSessionReused": { argTypes: [NETSOCKET_T], result: BOOL },
  "tls.sockGetSession": { argTypes: [NETSOCKET_T], result: VOID },
  "tls.sockPeerCert": { argTypes: [NETSOCKET_T, BOOL], result: DYN },
  "tls.sockAuthError": { argTypes: [NETSOCKET_T], result: VOID },
  "tls.sockOnSecureConnect": { argTypes: [NETSOCKET_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "tls.sockOnSession": { argTypes: [NETSOCKET_T, null, BOOL], result: VOID },
  // createSecureContext({ cert, key }) mints the opaque SNI-answer handle.
  "tls.createSecureContext": { argTypes: [null, null], result: SECURECTX_T },
  "tls.createSecureContextDyn": { argTypes: [DYN], result: SECURECTX_T },
  "tlsca.getDyn": { argTypes: [DYN], result: arrayOf(STRING) },
  // The CA-store introspection unit (scr_tls_ca.c): per-type cached PEM
  // string arrays and the default-set replacement.
  "tlsca.get": { argTypes: [STRING], result: arrayOf(STRING) },
  "tls.checkServerIdentity": { argTypes: [STRING, DYN], result: DYN },
  "tlsca.root": { argTypes: [], result: arrayOf(STRING) },
  "tlsca.set": { argTypes: [arrayOf(STRING)], result: VOID },
  "https.createServer": { argTypes: [null, null, null], result: NETSERVER_T },
  "https.createServerNoHandler": { argTypes: [null, null], result: NETSERVER_T },
  // http2's allowHTTP1 compatibility server (divergence 57): cert/key
  // like tls.createServer; the 'request' handler arrives separately via
  // http.serverOnRequest (shape checked in the libCall case, like
  // http.createServer's). serverOnSessionError's callback is any void
  // closure — it is released unread (no h2 session ever fires it).
  "http2.createSecureServer": { argTypes: [null, null], result: NETSERVER_T },
  // The SNI-callback form: arg 2 is the JS SNICallback closure — a
  // `(servername, cb) => void` func, or its `| undefined` union from the
  // conditional-spread spelling (the libCall case checks the shape).
  "http2.createSecureServerSni": { argTypes: [null, null, null], result: NETSERVER_T },
  // The ALPN=h2 server (createSecureServer without allowHTTP1): the real
  // h2 session machinery behind the TLS handshake.
  "http2.createSecureServerH2": { argTypes: [null, null], result: NETSERVER_T },
  "http.serverOnRequest": { argTypes: [NETSERVER_T, null, BOOL], result: VOID },
  "http2.serverOnSessionError": { argTypes: [NETSERVER_T, null], result: VOID },
  "http2.streamNoop": { argTypes: [], result: VOID },
  "http2.streamUndefCall": { argTypes: [STRING], result: VOID },
  // The REAL h2c surface (scr_http2.c). Callback slots are null (the
  // emitter picks the thunk); pairs slots are string arrays; the
  // endStream tri-state and event flags ride as f64.
  "http2.createServer": { argTypes: [], result: NETSERVER_T },
  "http2.createServerReq": { argTypes: [null], result: NETSERVER_T },
  "http2.serverOnStream": { argTypes: [NETSERVER_T, null, BOOL], result: VOID },
  "http2.serverOnSession": { argTypes: [NETSERVER_T, null, BOOL], result: VOID },
  // connect(authority, reject, ca[, cb]): the TLS client knobs an https
  // authority reads (inert on http ones, exactly Node); ca is a PEM
  // string/Buffer ("" = the system anchors).
  "http2.connect": { argTypes: [STRING, BOOL, null], result: HTTP2SESSION_T },
  "http2.connectCb": { argTypes: [STRING, BOOL, null, null], result: HTTP2SESSION_T },
  "http2.sessionRequest": { argTypes: [HTTP2SESSION_T, arrayOf(STRING), F64], result: HTTP2STREAM_T },
  "http2.sessionClose": { argTypes: [HTTP2SESSION_T], result: VOID },
  "http2.sessionCloseCb": { argTypes: [HTTP2SESSION_T, null], result: VOID },
  "http2.sessionDestroy": { argTypes: [HTTP2SESSION_T], result: VOID },
  "http2.sessionOnClose": { argTypes: [HTTP2SESSION_T, null, BOOL], result: VOID },
  "http2.sessionOnError": { argTypes: [HTTP2SESSION_T, null, BOOL], result: VOID },
  "http2.sessionOnConnect": { argTypes: [HTTP2SESSION_T, null, BOOL], result: VOID },
  "http2.sessionOnStream": { argTypes: [HTTP2SESSION_T, null, BOOL], result: VOID },
  "http2.sessionOnGoaway": { argTypes: [HTTP2SESSION_T, null, BOOL], result: VOID },
  "http2.sessionClosed": { argTypes: [HTTP2SESSION_T], result: BOOL },
  "http2.sessionDestroyed": { argTypes: [HTTP2SESSION_T], result: BOOL },
  "http2.sessionEncrypted": { argTypes: [HTTP2SESSION_T], result: BOOL },
  "http2.sessionType": { argTypes: [HTTP2SESSION_T], result: F64 },
  "http2.sessionAlpn": { argTypes: [HTTP2SESSION_T], result: STRING },
  "http2.sessionSocket": { argTypes: [HTTP2SESSION_T], result: NETSOCKET_T },
  "http2.streamRespond": { argTypes: [HTTP2STREAM_T, arrayOf(STRING), BOOL], result: VOID },
  "http2.streamWrite": { argTypes: [HTTP2STREAM_T, STRING], result: VOID },
  "http2.streamWriteBytes": { argTypes: [HTTP2STREAM_T, BYTES_U8], result: VOID },
  "http2.streamEnd": { argTypes: [HTTP2STREAM_T], result: VOID },
  "http2.streamEndStr": { argTypes: [HTTP2STREAM_T, STRING], result: VOID },
  "http2.streamEndBytes": { argTypes: [HTTP2STREAM_T, BYTES_U8], result: VOID },
  "http2.streamClose": { argTypes: [HTTP2STREAM_T, F64], result: VOID },
  "http2.streamCloseCb": { argTypes: [HTTP2STREAM_T, F64, null], result: VOID },
  "http2.streamDestroy": { argTypes: [HTTP2STREAM_T], result: VOID },
  "http2.sessionSettings0": { argTypes: [HTTP2SESSION_T], result: VOID },
  "http2.sessionSettings": { argTypes: [HTTP2SESSION_T, DYN], result: VOID },
  "http2.sessionSettingsDynCb": { argTypes: [HTTP2SESSION_T, DYN, DYN], result: VOID },
  "http2.sessionSettingsCb0": { argTypes: [HTTP2SESSION_T, DYN, { kind: "func", params: [], ret: VOID }], result: VOID },
  "http2.sessionOnSettingsDyn": { argTypes: [HTTP2SESSION_T, DYN, BOOL, BOOL], result: VOID },
  "http2.sessionOnSettings0": { argTypes: [HTTP2SESSION_T, { kind: "func", params: [], ret: VOID }, BOOL, BOOL], result: VOID },
  "http2.sessionSettingsGet": { argTypes: [HTTP2SESSION_T, BOOL], result: DYN },
  "http2.sessionPendingSettingsAck": { argTypes: [HTTP2SESSION_T], result: BOOL },
  "http2.getDefaultSettings": { argTypes: [], result: DYN },
  "http2.streamSetEncoding": { argTypes: [HTTP2STREAM_T, STRING], result: VOID },
  "http2.streamSetEncodingRet": { argTypes: [HTTP2STREAM_T, STRING], result: HTTP2STREAM_T },
  "http2.streamResume": { argTypes: [HTTP2STREAM_T], result: VOID },
  "http2.streamPause": { argTypes: [HTTP2STREAM_T], result: VOID },
  "http2.streamOnData": { argTypes: [HTTP2STREAM_T, null, BOOL], result: VOID },
  "http2.streamOnEnd": { argTypes: [HTTP2STREAM_T, null, BOOL], result: VOID },
  "http2.streamOnClose": { argTypes: [HTTP2STREAM_T, null, BOOL], result: VOID },
  "http2.streamOnAborted": { argTypes: [HTTP2STREAM_T, null, BOOL], result: VOID },
  "http2.streamOnError": { argTypes: [HTTP2STREAM_T, null, BOOL], result: VOID },
  "http2.streamOnResponse": { argTypes: [HTTP2STREAM_T, null, BOOL], result: VOID },
  "http2.streamId": { argTypes: [HTTP2STREAM_T], result: F64 },
  "http2.streamRstCode": { argTypes: [HTTP2STREAM_T], result: F64 },
  "http2.streamDestroyed": { argTypes: [HTTP2STREAM_T], result: BOOL },
  "http2.streamClosed": { argTypes: [HTTP2STREAM_T], result: BOOL },
  "http2.streamAborted": { argTypes: [HTTP2STREAM_T], result: BOOL },
  "http2.streamPending": { argTypes: [HTTP2STREAM_T], result: BOOL },
  "http2.streamSession": { argTypes: [HTTP2STREAM_T], result: HTTP2SESSION_T },
  // The createConnection forms: arg 0 is the dialer closure (() =>
  // Socket — the libCall case checks), then path/method/timeout/headers/
  // autoEnd like http.request.
  "http.requestConn": { argTypes: [null, STRING, STRING, F64, arrayOf(STRING), BOOL], result: HTTPCLIENTREQ_T },
  "http.requestConnCb": { argTypes: [null, STRING, STRING, F64, arrayOf(STRING), BOOL, null], result: HTTPCLIENTREQ_T },
  "https.request": { argTypes: [STRING, F64, STRING, STRING, F64, arrayOf(STRING), BOOL, BOOL, null], result: HTTPCLIENTREQ_T },
  "https.requestCb": { argTypes: [STRING, F64, STRING, STRING, F64, arrayOf(STRING), BOOL, BOOL, null, null], result: HTTPCLIENTREQ_T },
  "https.requestUrl": { argTypes: [STRING, STRING, BOOL], result: HTTPCLIENTREQ_T },
  "https.requestUrlCb": { argTypes: [STRING, STRING, BOOL, null], result: HTTPCLIENTREQ_T },
  // The TLS twin: the ca slot is a PEM string OR a Buffer, so it stays
  // unchecked here exactly like https.request's.
  "https.requestUrlOpts": { argTypes: [STRING, STRING, F64, arrayOf(STRING), BOOL, BOOL, null], result: HTTPCLIENTREQ_T },
  "https.requestUrlAgent": { argTypes: [STRING, STRING, F64, arrayOf(STRING), BOOL, BOOL, null, DYN], result: HTTPCLIENTREQ_T },
  "https.requestUrlAgentCb": { argTypes: [STRING, STRING, F64, arrayOf(STRING), BOOL, BOOL, null, DYN, null], result: HTTPCLIENTREQ_T },
  "https.requestUrlOptsCb": { argTypes: [STRING, STRING, F64, arrayOf(STRING), BOOL, BOOL, null, null], result: HTTPCLIENTREQ_T },
  "https.requestAgent": { argTypes: [STRING, F64, STRING, STRING, F64, arrayOf(STRING), BOOL, BOOL, null, DYN], result: HTTPCLIENTREQ_T },
  "https.requestAgentCb": { argTypes: [STRING, F64, STRING, STRING, F64, arrayOf(STRING), BOOL, BOOL, null, DYN, null], result: HTTPCLIENTREQ_T },
  // The requestFn binding's runtime-secure rows: https.request's shape
  // with the leading `secure` bool.
  "https.requestFn": { argTypes: [BOOL, STRING, F64, STRING, STRING, F64, arrayOf(STRING), BOOL, BOOL, null], result: HTTPCLIENTREQ_T },
  "https.requestFnCb": { argTypes: [BOOL, STRING, F64, STRING, STRING, F64, arrayOf(STRING), BOOL, BOOL, null, null], result: HTTPCLIENTREQ_T },
  "http.clientWrite": { argTypes: [HTTPCLIENTREQ_T, STRING], result: VOID },
  "http.clientWriteBytes": { argTypes: [HTTPCLIENTREQ_T, BYTES_U8], result: VOID },
  "http.clientEnd": { argTypes: [HTTPCLIENTREQ_T], result: VOID },
  "http.clientSetTimeout": { argTypes: [HTTPCLIENTREQ_T, F64], result: HTTPCLIENTREQ_T },
  "http.clientSetTimeoutOn": { argTypes: [HTTPCLIENTREQ_T, F64, { kind: "func", params: [], ret: VOID }], result: HTTPCLIENTREQ_T },
  "http.reqSetTimeout": { argTypes: [HTTPREQ_T, F64], result: HTTPREQ_T },
  "http.reqSetTimeoutOn": { argTypes: [HTTPREQ_T, F64, { kind: "func", params: [], ret: VOID }], result: HTTPREQ_T },
  "http.resSetTimeout": { argTypes: [HTTPRES_T, F64], result: HTTPRES_T },
  "http.resSetTimeoutOn": { argTypes: [HTTPRES_T, F64, { kind: "func", params: [], ret: VOID }], result: HTTPRES_T },
  "http.clientEndStr": { argTypes: [HTTPCLIENTREQ_T, STRING], result: VOID },
  "http.clientEndBytes": { argTypes: [HTTPCLIENTREQ_T, BYTES_U8], result: VOID },
  "http.clientWriteDyn": { argTypes: [HTTPCLIENTREQ_T, DYN], result: VOID },
  "http.clientEndDyn": { argTypes: [HTTPCLIENTREQ_T, DYN], result: VOID },
  "http.clientDestroy": { argTypes: [HTTPCLIENTREQ_T], result: VOID },
  // arg 1 is an %Error-rooted instance; the lowerer proves the root and
  // upcasts, so the slot is unchecked here exactly as stream.destroyErr's is.
  "http.clientDestroyErr": { argTypes: [HTTPCLIENTREQ_T, null], result: VOID },
  // arg 1 is checked-dynamic (the runtime applies Node's `if (err)`; see scr_stream_dyn.c).
  "http.clientDestroyDyn": { argTypes: [HTTPCLIENTREQ_T, DYN], result: VOID },
  // arg 0 is the source stream (an object type, like readable.pipe's);
  // the result is the DESTINATION, which is what Node's pipe() answers.
  "http.clientPipeFrom": { argTypes: [null, HTTPCLIENTREQ_T, BOOL], result: HTTPCLIENTREQ_T },
  "http.clientDestroyed": { argTypes: [HTTPCLIENTREQ_T], result: BOOL },
  "http.clientReusedSocket": { argTypes: [HTTPCLIENTREQ_T], result: BOOL },
  "http.clientOnResponse": { argTypes: [HTTPCLIENTREQ_T, null, BOOL], result: VOID },
  "http.clientOnError": { argTypes: [HTTPCLIENTREQ_T, null, BOOL], result: VOID },
  "http.clientOnTimeout": { argTypes: [HTTPCLIENTREQ_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "http.clientOnClose": { argTypes: [HTTPCLIENTREQ_T, { kind: "func", params: [], ret: VOID }, BOOL], result: VOID },
  "cp.execSync": {
    argTypes: [STRING, arrayOf(STRING), BOOL, STRING, BOOL, STRING, BOOL, arrayOf(STRING), F64, F64, F64],
    result: STRING,
  },
  "cp.execCapture": {
    argTypes: [STRING, arrayOf(STRING), STRING, BOOL, arrayOf(STRING), F64],
    result: SPAWNRES_T,
  },
  "cp.spawn": { argTypes: [STRING, arrayOf(STRING)], result: CHILD_T },
  // spawn's options form: per-slot stdio modes (0 ignore / 1 inherit /
  // 2 fd) with the out/err fds for mode 2, detached, env replacement
  // pairs, cwd ("" = inherit).
  "cp.spawnOpts": {
    argTypes: [STRING, arrayOf(STRING), F64, F64, F64, F64, F64, BOOL, BOOL, arrayOf(STRING), STRING],
    result: CHILD_T,
  },
  // The callback's func type is program-dependent (zero params, or the
  // `number | null` union / the %Error class) — the libCall case checks
  // the shape; the slot here only pins arity and the child receiver.
  "child.onExit": { argTypes: [CHILD_T, null], result: VOID },
  "child.onError": { argTypes: [CHILD_T, null], result: VOID },
  // Like process.envGet, spawnRes.status's result type is program-dependent
  // (the interned `number | null` union) — the libCall case checks the arms.
  "spawnRes.status": { argTypes: [SPAWNRES_T], result: VOID },
  // spawnRes.error's result is the interned `Error | undefined` union —
  // the libCall case checks the arms, the spawnRes.status pattern.
  "spawnRes.error": { argTypes: [SPAWNRES_T], result: VOID },
  // spawnRes.signal's result is the interned `string | null` union —
  // same pattern.
  "spawnRes.signal": { argTypes: [SPAWNRES_T], result: VOID },
  // The ChildProcess lifecycle members: pid/exitCode are program-dependent
  // unions (`number | undefined` / `number | null` — the libCall case
  // checks the arms, the spawnRes.status pattern).
  "child.pid": { argTypes: [CHILD_T], result: VOID },
  "child.exitCode": { argTypes: [CHILD_T], result: VOID },
  // The close-override pair: the bound close's result func type and the
  // override's func argument are program-dependent (the callback union's
  // tags) — the slots pin the server receiver; the libCall case checks
  // the bound value's shape.
  "net.serverCloseBind": { argTypes: [NETSERVER_T], result: VOID },
  "net.serverSetCloseOverride": { argTypes: [NETSERVER_T, null], result: VOID },
  // The piped-output stream reads: `Readable | null` unions (the libCall
  // case checks the arms — the child.pid pattern with a ref arm).
  "child.stdout": { argTypes: [CHILD_T], result: VOID },
  "child.stderr": { argTypes: [CHILD_T], result: VOID },
  // Listener registrations: callback func shapes are program-dependent
  // (zero-param / Buffer / Buffer-armed union) — the slots pin arity,
  // the stream receiver, and the once-flag. The result is the receiver
  // itself (Node's `this`), +1, so `s.on(a).on(b)` chains.
  "stream.onData": { argTypes: [CHILDSTREAM_T, null, BOOL], result: CHILDSTREAM_T },
  "stream.onEnd": { argTypes: [CHILDSTREAM_T, null, BOOL], result: CHILDSTREAM_T },
  "procStream.write": { argTypes: [PROCSTREAM_T, STRING], result: BOOL },
  "child.killed": { argTypes: [CHILD_T], result: BOOL },
  "child.kill": { argTypes: [CHILD_T, STRING], result: BOOL },
  "child.killNum": { argTypes: [CHILD_T, F64], result: BOOL },
  "child.unref": { argTypes: [CHILD_T], result: VOID },
  "spawnRes.stdout": { argTypes: [SPAWNRES_T], result: STRING },
  "spawnRes.stderr": { argTypes: [SPAWNRES_T], result: STRING },
  "spawnRes.hasOutput": { argTypes: [SPAWNRES_T], result: BOOL },
  "crypto.randomUUID": { argTypes: [], result: STRING },
  // Any two bytes values (the widths fold at runtime); byte-length
  // mismatch throws rather than answering.
  "crypto.timingSafeEqual": { argTypes: [null, null], result: BOOL },
  // The argument's own typed array (kind and element checked in the libCall case).
  "crypto.getRandomValues": { argTypes: [null], result: BYTES_U8_T },
  "crypto.randomBytesToString": { argTypes: [F64, STRING], result: STRING },
  "crypto.randomBytes": { argTypes: [F64], result: BYTES_U8 },
  "crypto.randomFillSync": { argTypes: [BYTES_U8, F64, F64, BOOL], result: BYTES_U8 },
  "crypto.randomFillSyncDyn": { argTypes: [DYN, F64, F64, BOOL], result: DYN },
  "crypto.randomFillDeferred": {
    argTypes: [BYTES_U8, F64, F64, BOOL, { kind: "func", params: [], ret: VOID }],
    result: VOID,
  },
  "crypto.randomInt": { argTypes: [F64, F64], result: F64 },
  "crypto.randomIntAsync": { argTypes: [F64, F64], result: { kind: "promise", inner: F64 } },
  "crypto.randomBytesAsync": { argTypes: [F64], result: { kind: "promise", inner: BYTES_U8 } },
  "crypto.pbkdf2Sha256": { argTypes: [BYTES_U8, BYTES_U8, F64, F64], result: BYTES_U8 },
  "crypto.pbkdf2Sha256Async": { argTypes: [BYTES_U8, BYTES_U8, F64, F64], result: { kind: "promise", inner: BYTES_U8 } },
  // ikm, salt, info, keylen — the ArrayBuffer result is the OPAQUE flavor,
  // matching what @types/node declares hkdfSync to return.
  "crypto.hkdfSha256": { argTypes: [BYTES_U8, BYTES_U8, BYTES_U8, F64], result: bytesOf("buf") },
  "crypto.hashDigestStr": { argTypes: [STRING, STRING, STRING], result: STRING },
  "crypto.hashDigestBytes": { argTypes: [STRING, BYTES_U8, STRING], result: STRING },
  "crypto.hashDigestStrRaw": { argTypes: [STRING, STRING], result: BYTES_U8 },
  "crypto.hashDigestBytesRaw": { argTypes: [STRING, BYTES_U8], result: BYTES_U8 },
  "crypto.updateStrEnc": { argTypes: [STRING, STRING], result: BYTES_U8 },
  "crypto.updateBytesEnc": { argTypes: [BYTES_U8, STRING], result: BYTES_U8 },
  "crypto.inputBytesEnc": { argTypes: [DYN, STRING], result: BYTES_U8 },
  "crypto.createHash": { argTypes: [STRING], result: HASH_T },
  "crypto.hashUpdateStr": { argTypes: [HASH_T, STRING], result: HASH_T },
  "crypto.hashUpdateBytes": { argTypes: [HASH_T, BYTES_U8], result: HASH_T },
  "crypto.hashDigestRaw": { argTypes: [HASH_T], result: BYTES_U8 },
  "crypto.hashDigestEnc": { argTypes: [HASH_T, STRING], result: STRING },
  "crypto.createHmacBytes": { argTypes: [STRING, BYTES_U8], result: HMAC_T },
  "crypto.createHmacStr": { argTypes: [STRING, STRING], result: HMAC_T },
  "crypto.createHmacKey": { argTypes: [STRING, KEYOBJ_T], result: HMAC_T },
  "cipher.newBytes": { argTypes: [STRING, BYTES_U8_T, BYTES_U8_T], result: CIPHER_T },
  "cipher.newKey": { argTypes: [STRING, KEYOBJ_T, BYTES_U8_T], result: CIPHER_T },
  "decipher.newBytes": { argTypes: [STRING, BYTES_U8_T, BYTES_U8_T], result: DECIPHER_T },
  "decipher.newKey": { argTypes: [STRING, KEYOBJ_T, BYTES_U8_T], result: DECIPHER_T },
  "cipher.update": { argTypes: [CIPHER_T, BYTES_U8_T], result: BYTES_U8_T },
  "cipher.final": { argTypes: [CIPHER_T], result: BYTES_U8_T },
  "cipher.setAAD": { argTypes: [CIPHER_T, BYTES_U8_T], result: CIPHER_T },
  "cipher.getAuthTag": { argTypes: [CIPHER_T], result: BYTES_U8_T },
  "decipher.update": { argTypes: [DECIPHER_T, BYTES_U8_T], result: BYTES_U8_T },
  "decipher.final": { argTypes: [DECIPHER_T], result: BYTES_U8_T },
  "decipher.setAAD": { argTypes: [DECIPHER_T, BYTES_U8_T], result: DECIPHER_T },
  "decipher.setAuthTag": { argTypes: [DECIPHER_T, BYTES_U8_T], result: DECIPHER_T },
  "crypto.hmacUpdateStr": { argTypes: [HMAC_T, STRING], result: HMAC_T },
  "crypto.hmacUpdateBytes": { argTypes: [HMAC_T, BYTES_U8], result: HMAC_T },
  "crypto.hmacDigestRaw": { argTypes: [HMAC_T], result: BYTES_U8 },
  "crypto.hmacDigestEnc": { argTypes: [HMAC_T, STRING], result: STRING },
  // The Buffer statics and the fs/zlib Buffer forms: fixed always-u8
  // signatures (Buffer IS a Uint8Array — one bytes kind).
  "buffer.fromStr": { argTypes: [STRING, STRING], result: BYTES_U8 },
  "buffer.fromDyn": { argTypes: [DYN], result: BYTES_U8 },
  "buffer.byteLenDyn": { argTypes: [DYN, DYN], result: F64 },
  "buffer.isEncodingDyn": { argTypes: [DYN], result: BOOL },
  "crypto.inputBytes": { argTypes: [DYN], result: BYTES_U8 },
  "bytes.argChk": { argTypes: [DYN, STRING], result: BYTES_U8 },
  "text.decodeDyn": { argTypes: [DYN], result: STRING },
  "text.destDyn": { argTypes: [DYN], result: BYTES_U8 },
  "buffer.concat": { argTypes: [arrayOf(BYTES_U8)], result: BYTES_U8 },
  "buffer.byteLenStr": { argTypes: [STRING, STRING], result: F64 },
  "buffer.isEncoding": { argTypes: [STRING], result: BOOL },
  "buffer.concatLen": { argTypes: [arrayOf(BYTES_U8), F64], result: BYTES_U8 },
  "buffer.concatDyn": { argTypes: [DYN], result: BYTES_U8 },
  "array.sortDyn": { argTypes: [arrayOf(DYN)], result: arrayOf(DYN) },
  "array.toSortedDyn": { argTypes: [arrayOf(DYN)], result: arrayOf(DYN) },
  "array.fromDynIter": { argTypes: [DYN, STRING], result: arrayOf(DYN) },
  "array.toF64Dyn": { argTypes: [arrayOf(DYN)], result: arrayOf(F64) },
  "dyn.dataViewNew": { argTypes: [DYN, DYN, DYN], result: BYTES_U8 },
  "dyn.u8ViewNew": { argTypes: [DYN, DYN, DYN], result: BYTES_U8 },
  "buffer.concatDynLen": { argTypes: [DYN, DYN], result: BYTES_U8 },
  // The bytes FLAVOR trio (see nodes.ts): the marks answer their own
  // argument, so they wrap a fresh construction in place; isBuffer takes
  // the read site's diagnostic text as its second argument, for the
  // refusal an UNCLASSIFIED value raises.
  "bytes.markBuffer": { argTypes: [BYTES_U8], result: BYTES_U8 },
  "bytes.markPlain": { argTypes: [BYTES_U8], result: BYTES_U8 },
  "bytes.markDataView": { argTypes: [BYTES_U8], result: BYTES_U8 },
  "bytes.isBuffer": { argTypes: [BYTES_U8, STRING], result: BOOL },
  "str.asciiSpan": { argTypes: [STRING], result: F64 },
  "bytes.copyAsciiLoop": { argTypes: [BYTES_U8, F64, F64, STRING, F64, F64], result: BOOL },
  "bytes.skipEqual": { argTypes: [BYTES_U8, F64, F64, BYTES_U8, F64, F64, F64, F64], result: F64 },
  "bytes.takesNative": { argTypes: [BYTES_U8, F64], result: BOOL },
  "bytes.toStringEnc": { argTypes: [BYTES_U8, STRING, F64, F64], result: STRING },
  "dyn.isBuffer": { argTypes: [DYN, STRING], result: BOOL },
  "bytes.isDataView": { argTypes: [BYTES_U8], result: BOOL },
  "bytes.isPlainU8": { argTypes: [BYTES_U8, STRING], result: BOOL },
  // The checked-dynamic compare/equals validators (Node's argument
  // ladders over dyn-boxed invalid-input probes).
  "buffer.compareChk": { argTypes: [DYN, DYN], result: F64 },
  "bytes.equalsChk": { argTypes: [BYTES_U8, DYN], result: BOOL },
  "bytes.compareChk": { argTypes: [BYTES_U8, DYN, DYN, DYN, DYN, DYN], result: F64 },
  "buffer.newStringFail": { argTypes: [DYN], result: BYTES_U8 },
  "fs.toUnixTimestamp": { argTypes: [DYN], result: F64 },
  "fs.existsChk": { argTypes: [DYN, DYN], result: DYN },
  "fs.readFileCb": { argTypes: [DYN, DYN, DYN], result: DYN },
  "fs.writeFileCb": { argTypes: [DYN, DYN, DYN, DYN], result: DYN },
  "fs.writeFileOpts": { argTypes: [DYN, DYN, DYN, BOOL], result: VOID },
  "fsp.writeFileOpts": { argTypes: [DYN, DYN, DYN, BOOL], result: { kind: "promise", inner: VOID } },
  "fs.appendFileCb": { argTypes: [DYN, DYN, DYN, DYN], result: DYN },
  "fs.mkdirCb": { argTypes: [DYN, DYN, DYN], result: DYN },
  "fs.unlinkCb": { argTypes: [DYN, DYN], result: DYN },
  "fs.renameCb": { argTypes: [DYN, DYN, DYN], result: DYN },
  "fs.mkdtempCb": { argTypes: [DYN, DYN, DYN], result: DYN },
  "fs.readdirCb": { argTypes: [DYN, DYN, DYN], result: DYN },
  "fs.readdirDyn": { argTypes: [DYN, DYN], result: DYN },
  "fs.mkdtempSyncOpts": { argTypes: [DYN, DYN], result: DYN },
  "fs.readCb": { argTypes: [DYN, DYN, DYN, DYN, DYN, DYN, F64], result: DYN },
  "fs.lchmodCb": { argTypes: [DYN, DYN, DYN], result: DYN },
  "fs.openCb": { argTypes: [DYN, DYN, DYN, DYN, F64], result: DYN },
  "fs.closeCb": { argTypes: [DYN, DYN], result: DYN },
  "fs.writeCb": { argTypes: [DYN, DYN, DYN, DYN, DYN, DYN], result: DYN },
  "fs.chmodCb": { argTypes: [DYN, DYN, DYN], result: DYN },
  "fs.lchmodSyncChk": { argTypes: [DYN, DYN], result: DYN },
  "fsp.lchmodChk": { argTypes: [DYN, DYN], result: { kind: "promise", inner: VOID } },
  "fsp.readdirDyn": { argTypes: [DYN, DYN], result: { kind: "promise", inner: DYN } },
  "error.argTypeThrow": { argTypes: [STRING, STRING, DYN], result: VOID },
  "error.propTypeThrow": { argTypes: [STRING, STRING, DYN], result: VOID },
  "emitter.setMaxChk": { argTypes: [null, DYN], result: VOID },
  "emitter.setDefaultMaxChk": { argTypes: [DYN, STRING], result: VOID },
  "fs.readFileSyncBytes": { argTypes: [STRING], result: BYTES_U8 },
  "fs.writeFileSyncBytes": { argTypes: [STRING, BYTES_U8], result: VOID },
  "fsp.readFileBytes": { argTypes: [STRING], result: { kind: "promise", inner: BYTES_U8 } },
  "zlib.deflateSync": { argTypes: [BYTES_U8], result: BYTES_U8 },
  "zlib.syncDyn": { argTypes: [F64, DYN, DYN], result: BYTES_U8 },
  "zlib.cbDyn": { argTypes: [F64, DYN, DYN, DYN], result: VOID },
  "zlib.inflateSync": { argTypes: [BYTES_U8], result: BYTES_U8 },
  // The gzip-container twins over the SAME codec: the runtime's mode
  // argument picks the header (2 = gzip, 3 = inflate's auto-detect,
  // which is exactly what Node's unzip does).
  "zlib.gzipSync": { argTypes: [BYTES_U8], result: BYTES_U8 },
  "zlib.gunzipSync": { argTypes: [BYTES_U8], result: BYTES_U8 },
  "zlib.unzipSync": { argTypes: [BYTES_U8], result: BYTES_U8 },
  "zlib.deflateAsync": { argTypes: [BYTES_U8], result: { kind: "promise", inner: BYTES_U8 } },
  "zlib.deflateAsyncLevel": { argTypes: [BYTES_U8, F64], result: { kind: "promise", inner: BYTES_U8 } },
  "zlib.unzipAsync": { argTypes: [BYTES_U8], result: { kind: "promise", inner: BYTES_U8 } },
  "zlib.deflateRawSync": { argTypes: [BYTES_U8], result: BYTES_U8 },
  "zlib.inflateRawSync": { argTypes: [BYTES_U8], result: BYTES_U8 },
  "zlib.deflateRawAsync": { argTypes: [BYTES_U8], result: { kind: "promise", inner: BYTES_U8 } },
  "zlib.inflateRawAsync": { argTypes: [BYTES_U8], result: { kind: "promise", inner: BYTES_U8 } },
  // The streaming decompressors: no arguments (an options object fences
  // at the call), and a %Transform out — the same class `new Transform()`
  // makes, so every downstream stream lowering accepts it unchanged.
  "zlib.createInflate": { argTypes: [], result: { kind: "object", className: "%Transform" } },
  "zlib.createInflateRaw": { argTypes: [], result: { kind: "object", className: "%Transform" } },
  "zlib.createGunzip": { argTypes: [], result: { kind: "object", className: "%Transform" } },
  "zlib.createUnzip": { argTypes: [], result: { kind: "object", className: "%Transform" } },
  "zlib.createStream": { argTypes: [F64, DYN], result: { kind: "object", className: "%Transform" } },
  "zlib.flush": { argTypes: [null, F64], result: VOID },
  "zlib.flushCb": { argTypes: [null, F64, null], result: VOID },
  "zlib.params": { argTypes: [null, F64, F64, null], result: VOID },
  "zlib.reset": { argTypes: [null], result: VOID },
  "zlib.close": { argTypes: [null, DYN], result: VOID },
  "zlib.bytesWritten": { argTypes: [null], result: F64 },
  "process.stdoutWriteBytes": { argTypes: [BYTES_U8], result: BOOL },
  "process.stderrWriteBytes": { argTypes: [BYTES_U8], result: BOOL },
  "fsp.readFile": { argTypes: [STRING, STRING], result: { kind: "promise", inner: STRING } },
  "fsp.writeFile": { argTypes: [STRING, STRING], result: { kind: "promise", inner: VOID } },
  "fsp.mkdir": { argTypes: [STRING], result: { kind: "promise", inner: VOID } },
  "fsp.mkdirMode": { argTypes: [STRING, F64], result: { kind: "promise", inner: VOID } },
  "fsp.mkdirRecursive": { argTypes: [STRING], result: { kind: "promise", inner: VOID } },
  "fsp.mkdirRecursiveMode": { argTypes: [STRING, F64], result: { kind: "promise", inner: VOID } },
  "fsp.unlink": { argTypes: [STRING], result: { kind: "promise", inner: VOID } },
  "fsp.rename": { argTypes: [STRING, STRING], result: { kind: "promise", inner: VOID } },
  "fsp.chmod": { argTypes: [STRING, F64], result: { kind: "promise", inner: VOID } },
  "fsp.readdir": { argTypes: [STRING], result: { kind: "promise", inner: arrayOf(STRING) } },
  "fsp.rm": { argTypes: [STRING], result: { kind: "promise", inner: VOID } },
  "fsp.rmOpts": { argTypes: [STRING, BOOL, BOOL], result: { kind: "promise", inner: VOID } },
  "fsp.stat": { argTypes: [STRING], result: { kind: "promise", inner: STATS_T } },
  "fsp.open": { argTypes: [STRING, STRING], result: { kind: "promise", inner: FILEHANDLE_T } },
  "fh.read": { argTypes: [FILEHANDLE_T, BYTES_U8, F64, F64, F64], result: F64 },
  "fh.readCur": { argTypes: [FILEHANDLE_T, BYTES_U8, F64, F64], result: F64 },
  "fh.close": { argTypes: [FILEHANDLE_T], result: { kind: "promise", inner: VOID } },
  "fh.fd": { argTypes: [FILEHANDLE_T], result: F64 },
  "process.argv": { argTypes: [], result: arrayOf(STRING) },
  "process.platform": { argTypes: [], result: STRING },
  // The one libCall whose result type is program-dependent (union ids are
  // per-module): the `result` here is a placeholder — the libCall case
  // checks the union's ARMS ([string, undefinedT] in canonical order)
  // against the module's registry instead.
  "process.envGet": { argTypes: [STRING], result: VOID },
  "process.envSet": { argTypes: [STRING, STRING], result: VOID },
  "process.envUnset": { argTypes: [STRING], result: VOID },
  "process.envPairs": { argTypes: [], result: arrayOf(STRING) },
  "process.exit": { argTypes: [F64], result: VOID },
  "process.exitDefault": { argTypes: [], result: VOID },
  "process.onUncaught": { argTypes: [DYN, BOOL], result: VOID },
  "process.offUncaught": { argTypes: [DYN], result: VOID },
  "process.exitDyn": { argTypes: [DYN], result: VOID },
  "process.exitCodeSetF64": { argTypes: [F64], result: VOID },
  "process.exitCodeSet": { argTypes: [DYN], result: VOID },
  "process.exitCodeGet": { argTypes: [], result: DYN },
  "process.depFlagGet": { argTypes: [F64], result: DYN },
  "process.depFlagSet": { argTypes: [F64, DYN], result: VOID },
  "process.noDeprecationIsTrue": { argTypes: [], result: BOOL },
  "process.nextTickDyn": { argTypes: [DYN, DYN], result: VOID },
  "process.cwd": { argTypes: [], result: STRING },
  "process.pid": { argTypes: [], result: F64 },
  "dyn.this": { argTypes: [], result: DYN },
  "error.noMessage": { argTypes: [], result: STRING },
  "dyn.thisSloppy": { argTypes: [], result: DYN },
  "dyn.isGlobalThis": { argTypes: [DYN], result: BOOL },
  "dyn.isAbsent": { argTypes: [DYN], result: BOOL },
  "dyn.fnIsSig": { argTypes: [DYN, STRING], result: BOOL },
  "dyn.requireFn": { argTypes: [DYN, STRING, BOOL], result: VOID },
  "dyn.tostrClosure": { argTypes: [DYN], result: { kind: "func", params: [], ret: STRING } },
  "dyn.moduleNsFinish": { argTypes: [DYN], result: DYN },
  "dyn.integrity": { argTypes: [DYN, F64], result: BOOL },
  "dyn.thisPush": { argTypes: [DYN], result: VOID },
  "dyn.thisPop": { argTypes: [], result: VOID },
  "process.getuid": { argTypes: [], result: F64 },
  "process.getgid": { argTypes: [], result: F64 },
  "process.execPath": { argTypes: [], result: STRING },
  "process.arch": { argTypes: [], result: STRING },
  "process.versionsNode": { argTypes: [], result: STRING },
  "process.version": { argTypes: [], result: STRING },
  "process.versionsOpenssl": { argTypes: [], result: STRING },
  "process.kill": { argTypes: [F64, STRING], result: BOOL },
  "process.killNum": { argTypes: [F64, F64], result: BOOL },
  "process.stdoutWrite": { argTypes: [STRING], result: BOOL },
  "process.stderrWrite": { argTypes: [STRING], result: BOOL },
  // error.new's result and the receiver slots are builtin-error classes —
  // program-dependent object types, checked in the libCall case.
  "error.new": { argTypes: [STRING], result: VOID },
  "error.nodeThrow": { argTypes: [F64, STRING, STRING], result: VOID },
  // The run-time-specifier require verdict: [specifier, resolvable-roots,
  // requiring file, node: builtin names, the '#' import scope]. Answers a
  // bool; throws for every case Node rejects. The last two are the
  // answers the root set cannot give: neither a 'node:' name nor a '#'
  // import is a bare specifier ROOT.
  // Always throws; the result is the replaced expression type (skipped
  // below with the rest of the always-throw family).
  "dyn.toStringCoerce": { argTypes: [DYN], result: STRING },
  "error.msgDyn": { argTypes: [DYN], result: STRING },
  // Always throws; the result is the READ's declared type (a typed dummy
  // the unwind abandons) — the libCall case skips the result check.
  "global.undefRead": { argTypes: [STRING], result: VOID },
  "global.esmRequireThrow": { argTypes: [STRING, STRING], result: VOID },
  // `X.name` through a class value: the arg is a program-dependent
  // classval (a null slot; the libCall case checks the kind).
  "class.name": { argTypes: [null], result: STRING },
  // `obj.constructor.name` over a hierarchy instance (a null slot; the
  // libCall case checks the arg is a class instance).
  "class.instanceName": { argTypes: [null], result: STRING },
  "error.stackLimitGet": { argTypes: [], result: F64 },
  "error.stackLimitSet": { argTypes: [F64], result: VOID },
  "error.ctor": { argTypes: [null, STRING], result: VOID },
  "error.toString": { argTypes: [null], result: STRING },
  // The MEMOISING `.stack` reader. Same receiver rule as error.toString
  // (an `%Error`-rooted pointer), same +1 string result.
  "error.stack": { argTypes: [null], result: STRING },
  "error.captureStack": { argTypes: [null], result: VOID },
  // Own expando properties of an error object: borrowed receiver, borrowed
  // key, borrowed dyn value in; propGet answers a +1 dyn.
  "error.propSet": { argTypes: [null, STRING, DYN], result: VOID },
  "error.propGet": { argTypes: [null, STRING], result: DYN },
  "error.setCause": { argTypes: [null, DYN], result: VOID },
  "error.installOptions": { argTypes: [null, DYN], result: VOID },
  "error.installRequiredCause": { argTypes: [null, DYN], result: VOID },
  // Receiver (any error-hierarchy object) and the program-dependent
  // `string | undefined` result are checked in the libCall case.
  "error.code": { argTypes: [null], result: VOID },
  // DOMException: construction takes the two dyn args (WebIDL's
  // resolution runs in the runtime); the %DOMException result is a
  // program-dependent object type, checked in the libCall case. The
  // read surface takes the %DOMException receiver (a null slot — the
  // libCall case checks the class name).
  "error.newDom": { argTypes: [DYN, DYN], result: VOID },
  "error.domCode": { argTypes: [null], result: F64 },
  "error.domHasCause": { argTypes: [null], result: BOOL },
  "error.domCause": { argTypes: [null], result: DYN },
  "error.ext": { argTypes: [null, STRING], result: DYN },
  "error.domClone": { argTypes: [null, DYN], result: VOID },
  "dyn.errInstanceof": { argTypes: [DYN, F64], result: BOOL },
  "tls.dynInstanceOf": { argTypes: [DYN], result: BOOL },
  "url.dynInstanceOf": { argTypes: [DYN], result: BOOL },
  "url.dynIsSearchParams": { argTypes: [DYN], result: BOOL },
  "stream.dynInstanceOf": { argTypes: [DYN, F64], result: BOOL },
  "dyn.objKeys": { argTypes: [DYN], result: DYN },
  "dyn.hasOwn": { argTypes: [DYN, STRING], result: BOOL },
  "dyn.getOwnPropDesc": { argTypes: [DYN, STRING], result: DYN },
  "dyn.forInAccessor": { argTypes: [DYN, STRING], result: BOOL },
  "dyn.forInKeys": { argTypes: [DYN], result: DYN },
  "dyn.forInCertain": { argTypes: [DYN, STRING], result: BOOL },
  "dyn.forInPlain": { argTypes: [DYN, STRING], result: BOOL },
  "dyn.objectToString": { argTypes: [DYN], result: STRING },
  "dyn.assign": { argTypes: [DYN, DYN], result: DYN },
  "dyn.restOf": { argTypes: [DYN, DYN], result: DYN },
  "dyn.packPush": { argTypes: [DYN, DYN], result: VOID },
  "dyn.packPushSpread": { argTypes: [DYN, DYN, STRING], result: VOID },
  "dyn.packPushSpreadIter": { argTypes: [DYN, DYN], result: VOID },
  "dyn.assignAll": { argTypes: [DYN, DYN], result: DYN },
  "dyn.objCreateNullProto": { argTypes: [], result: DYN },
  "dyn.errorProto": { argTypes: [], result: DYN },
  "dyn.errorClass": { argTypes: [F64], result: DYN },
  "dyn.u8Ctor": { argTypes: [], result: DYN },
  "dyn.promiseCtor": { argTypes: [], result: DYN },
  "dyn.bufferValue": { argTypes: [F64], result: DYN },
  "dyn.webCrypto": { argTypes: [], result: DYN },
  "dyn.u8Proto": { argTypes: [], result: DYN },
  "dyn.u8From": { argTypes: [], result: DYN },
  "dyn.u8Of": { argTypes: [], result: DYN },
  "dyn.objCreateProto": { argTypes: [DYN], result: DYN },
  "dyn.objCreateDescs": { argTypes: [DYN, DYN], result: DYN },
  "dyn.cloneOwn": { argTypes: [DYN], result: DYN },
  "cls.propsClone": { argTypes: [DYN], result: DYN },
  "dyn.objCreateNullDescs": { argTypes: [DYN], result: DYN },
  "dyn.ownNamesFence": { argTypes: [DYN], result: VOID },
  "dyn.ownNamesCtor": { argTypes: [DYN, DYN], result: VOID },
  "dyn.objValues": { argTypes: [DYN], result: DYN },
  "dyn.objEntries": { argTypes: [DYN], result: DYN },
  "dyn.structuredClone": { argTypes: [DYN, DYN], result: DYN },
  "dyn.cloneMissing": { argTypes: [], result: DYN },
  "dyn.cloneTransferFail": { argTypes: [], result: DYN },
  "regex.new": { argTypes: [STRING, STRING], result: REGEX },
  // node:events EventEmitter: receivers are emitter-hierarchy objects and
  // the chaining forms (on/off/removeAll/setMax) return the receiver's
  // own class — program-dependent object types, checked in the libCall
  // case. emitter.emit is the one VARIADIC libCall: args beyond
  // (recv, name) are the event's frontend-unified tuple, any borrowable
  // kind — the count check admits a longer list for it alone.
  "emitter.new": { argTypes: [], result: VOID },
  "emitter.ctor": { argTypes: [null], result: VOID },
  "emitter.on": { argTypes: [null, STRING, null, BOOL, BOOL], result: VOID },
  "emitter.onTwin": { argTypes: [null, STRING, null, BOOL, BOOL, null], result: VOID },
  "emitter.off": { argTypes: [null, STRING, null], result: VOID },
  // The dyn-adapted registration family (JS-lane checked-dynamic
  // listeners): checkListener has NO receiver (it validates the listener
  // argument alone); onDyn carries (recv, name, cb dyn, adapter func,
  // once, prepend), offDyn (recv, name, cb dyn).
  "emitter.checkListener": { argTypes: [DYN], result: VOID },
  "emitter.bindNextThis": { argTypes: [DYN], result: VOID },
  "emitter.setOwner": { argTypes: [null, DYN], result: VOID },
  "http.statusCodes": { argTypes: [], result: DYN },
  "emitter.onDyn": { argTypes: [null, STRING, DYN, null, BOOL, BOOL], result: VOID },
  "emitter.offDyn": { argTypes: [null, STRING, DYN], result: VOID },
  "emitter.removeAll": { argTypes: [null, STRING, BOOL], result: VOID },
  "emitter.emit": { argTypes: [null, STRING], result: BOOL },
  "emitter.emitError": { argTypes: [null, STRING, null], result: BOOL },
  "emitter.emitDyn": { argTypes: [null, DYN], result: BOOL },
  "emitter.fromDyn": { argTypes: [DYN], result: VOID },
  "emitter.count": { argTypes: [null, STRING], result: F64 },
  "emitter.countFn": { argTypes: [null, STRING, null], result: F64 },
  "emitter.names": { argTypes: [null], result: VOID },
  "emitter.listeners": { argTypes: [null, STRING], result: VOID },
  "emitter.onData": { argTypes: [null, STRING, null, BOOL, BOOL], result: VOID },
  "emitter.onDataDyn": { argTypes: [null, STRING, DYN, null, BOOL, BOOL], result: VOID },
  "emitter.emitData": { argTypes: [null, STRING, null], result: BOOL },
  "emitter.setMax": { argTypes: [null, F64], result: VOID },
  "emitter.getMax": { argTypes: [null], result: F64 },
  "emitter.fork": { argTypes: [null], result: VOID },
  "cls.ordCopy": { argTypes: [null, null], result: VOID },
  "emitter.setDefaultMax": { argTypes: [F64], result: VOID },
  "emitter.getDefaultMax": { argTypes: [], result: F64 },
  // node:stream: receivers are stream-hierarchy objects and several
  // results are program-dependent (the receiver's class, unions) — the
  // libCall case owns those checks. The constructors and a few methods
  // are VARIADIC (trailing option callbacks / the optional chunk+cb tail):
  // argTypes here is the fixed prefix, VARIADIC_LIB_FNS admits the rest.
  "readable.new": { argTypes: [F64, BOOL, BOOL, F64], result: VOID },
  "writable.new": { argTypes: [F64, BOOL, BOOL, F64], result: VOID },
  "duplex.new": { argTypes: [F64, F64, BOOL, BOOL, BOOL, BOOL, BOOL, F64], result: VOID },
  "transform.new": { argTypes: [F64, F64, BOOL, BOOL, BOOL, BOOL, BOOL, F64], result: VOID },
  "passthrough.new": { argTypes: [F64, F64, BOOL, BOOL, BOOL, BOOL, BOOL, F64], result: VOID },
  // The subclass-initialization twins: the borrowed receiver leads, then
  // the .new tail (variadic callbacks likewise).
  // The dyn-options twins: newDyn takes the record, initDyn the borrowed
  // receiver + record + fallback flags (trailing wrapper closures ride
  // the variadic tail like the static forms).
  "stream.setRead": { argTypes: [null, null], result: VOID },
  "stream.setWrite": { argTypes: [null, null], result: VOID },
  "stream.setFinal": { argTypes: [null, null], result: VOID },
  "stream.setDestroy": { argTypes: [null, null], result: VOID },
  "stream.setTransform": { argTypes: [null, null], result: VOID },
  "stream.setFlush": { argTypes: [null, null], result: VOID },
  "stream.hookOwn": { argTypes: [null, STRING, DYN], result: VOID },
  "stream.finished": { argTypes: [null, null], result: VOID },
  "stream.finishedDyn": { argTypes: [null, DYN], result: VOID },
  "stream.pipeline": { argTypes: [F64], result: VOID },
  "stream.pipelineDyn": { argTypes: [F64], result: VOID },
  "sp.finished": { argTypes: [null], result: { kind: "promise", inner: VOID } },
  "sp.pipeline": { argTypes: [F64], result: { kind: "promise", inner: VOID } },
  "sc.text": { argTypes: [null], result: { kind: "promise", inner: STRING } },
  "sc.json": { argTypes: [null], result: { kind: "promise", inner: DYN } },
  "sc.buffer": { argTypes: [null], result: { kind: "promise", inner: BYTES_U8 } },
  "readable.newDyn": { argTypes: [DYN], result: VOID },
  "writable.newDyn": { argTypes: [DYN], result: VOID },
  "duplex.newDyn": { argTypes: [DYN], result: VOID },
  "transform.newDyn": { argTypes: [DYN], result: VOID },
  "passthrough.newDyn": { argTypes: [DYN], result: VOID },
  "readable.initDyn": { argTypes: [null, DYN, F64], result: VOID },
  "writable.initDyn": { argTypes: [null, DYN, F64], result: VOID },
  "duplex.initDyn": { argTypes: [null, DYN, F64], result: VOID },
  "transform.initDyn": { argTypes: [null, DYN, F64], result: VOID },
  "passthrough.initDyn": { argTypes: [null, DYN, F64], result: VOID },
  "readable.init": { argTypes: [null, F64, BOOL, BOOL, F64], result: VOID },
  "writable.init": { argTypes: [null, F64, BOOL, BOOL, F64], result: VOID },
  "duplex.init": { argTypes: [null, F64, F64, BOOL, BOOL, BOOL, BOOL, BOOL, F64], result: VOID },
  "transform.init": { argTypes: [null, F64, F64, BOOL, BOOL, BOOL, BOOL, BOOL, F64], result: VOID },
  "passthrough.init": { argTypes: [null, F64, F64, BOOL, BOOL, BOOL, BOOL, BOOL, F64], result: VOID },
  "readable.push": { argTypes: [null, BYTES_U8], result: BOOL },
  "readable.pushStr": { argTypes: [null, STRING], result: BOOL },
  "readable.pushNull": { argTypes: [null], result: BOOL },
  "readable.pushU": { argTypes: [null, null], result: BOOL },
  "readable.pushDyn": { argTypes: [null, DYN], result: BOOL },
  "readable.unshift": { argTypes: [null, BYTES_U8], result: VOID },
  "readable.unshiftStr": { argTypes: [null, STRING], result: VOID },
  "readable.read": { argTypes: [null, F64], result: VOID },
  "readable.readDyn": { argTypes: [null, F64], result: DYN },
  "readable.objectMode": { argTypes: [null, F64], result: VOID },
  "readable.pause": { argTypes: [null], result: VOID },
  "readable.setEncoding": { argTypes: [null, STRING], result: VOID },
  "readable.pushStrEnc": { argTypes: [null, STRING, STRING], result: BOOL },
  "readable.pushEncoding": { argTypes: [null, STRING], result: VOID },
  "readable.nextChunk": { argTypes: [null], result: VOID },
  "readable.nextChunkDyn": { argTypes: [null], result: VOID },
  "readable.fromArr": { argTypes: [null, BOOL], result: VOID },
  "readable.fromAgen": { argTypes: [null, BOOL], result: VOID },
  "readable.resume": { argTypes: [null], result: VOID },
  "readable.isPaused": { argTypes: [null], result: BOOL },
  "readable.pipe": { argTypes: [null, null, BOOL], result: VOID },
  "readable.unpipe": { argTypes: [null], result: VOID },
  "readable.flowing": { argTypes: [null], result: VOID },
  "writable.write": { argTypes: [null, BYTES_U8], result: BOOL },
  "writable.writeStr": { argTypes: [null, STRING], result: BOOL },
  "writable.writeU": { argTypes: [null, null], result: BOOL },
  "writable.writeDyn": { argTypes: [null, DYN], result: BOOL },
  "writable.end": { argTypes: [null, F64], result: VOID },
  "writable.cork": { argTypes: [null], result: VOID },
  "writable.uncork": { argTypes: [null], result: VOID },
  "stream.destroy": { argTypes: [null], result: VOID },
  "stream.destroyErr": { argTypes: [null, null], result: VOID },
  "stream.destroyDyn": { argTypes: [null, DYN], result: VOID },
  "stream.dynThis": { argTypes: [null, DYN], result: VOID },
  "stream.prop": { argTypes: [null, STRING], result: VOID },
  "stream.errored": { argTypes: [null], result: VOID },
  // node:assert: pass/negated/deep/hasMsg are frontend-computed bools; the
  // message slot always carries a string ("" when hasMsg is false).
  "assert.ok": { argTypes: [BOOL, STRING], result: VOID },
  "assert.eqF64": { argTypes: [F64, F64, BOOL, BOOL, STRING, BOOL], result: VOID },
  "assert.eqStr": { argTypes: [STRING, STRING, BOOL, BOOL, STRING, BOOL], result: VOID },
  "assert.eqBool": { argTypes: [BOOL, BOOL, BOOL, BOOL, STRING, BOOL], result: VOID },
  "assert.deepResult": { argTypes: [BOOL, BOOL, STRING, BOOL], result: VOID },
  "assert.sameValue": { argTypes: [F64, F64], result: BOOL },
  // The deep-equality pair memo: both slots are program-dependent
  // (any cycle-capable record/array/map type).
  "assert.deqEnter": { argTypes: [null, null], result: BOOL },
  "assert.deqLeave": { argTypes: [], result: VOID },
  "assert.match": { argTypes: [STRING, REGEX, BOOL, STRING, BOOL], result: VOID },
  "assert.throwsNone": { argTypes: [BOOL, STRING, BOOL, STRING, BOOL], result: VOID },
  "assert.throwsMismatch": { argTypes: [STRING, { kind: "object", className: "%Error" }, STRING, BOOL], result: VOID },
  "assert.throwsRegex": { argTypes: [REGEX, { kind: "object", className: "%Error" }, STRING, BOOL], result: VOID },
  // Symbol strict equality (pointer identity; scr_symbol.c).
  "assert.eqSym": { argTypes: [{ kind: "symbol" }, { kind: "symbol" }, BOOL, BOOL, STRING, BOOL], result: VOID },
  // The equality quartet over checked-dynamic operands (the frontend
  // boxes a static side into the checked-dynamic tree first).
  "assert.eqDyn": { argTypes: [DYN, DYN, BOOL, BOOL, STRING, BOOL], result: VOID },
  // The throws(fn, {shape}) accumulator: begin/slot calls never throw;
  // shapeEnd throws the Comparison diff. The error slot is the
  // %Error-narrowed caught value.
  "assert.shapeBegin": { argTypes: [{ kind: "object", className: "%Error" }], result: VOID },
  "assert.shapeStr": { argTypes: [F64, STRING], result: VOID },
  "assert.shapeRe": { argTypes: [F64, REGEX], result: VOID },
  "assert.shapeEnd": { argTypes: [STRING, BOOL], result: VOID },
  "assert.regexErrTest": { argTypes: [REGEX, { kind: "object", className: "%Error" }], result: BOOL },
  "assert.unwantedRejection": { argTypes: [{ kind: "object", className: "%Error" }, STRING, BOOL], result: VOID },
  "assert.expectsErrDyn": { argTypes: [DYN, DYN, STRING, BOOL], result: VOID },
  // assert.ifError's typed entries (always throw; unit args never
  // lower). The error slot is program-dependent — any %Error-hierarchy
  // class, root or subclass (the insp.error precedent, null slot).
  "assert.ifErrorErr": { argTypes: [null], result: VOID },
  "assert.ifErrorF64": { argTypes: [F64], result: VOID },
  "assert.ifErrorStr": { argTypes: [STRING], result: VOID },
  "assert.ifErrorBool": { argTypes: [BOOL], result: VOID },
  "assert.ifErrorDyn": { argTypes: [DYN], result: VOID },
  // Bytes equality: the two value slots are any bytes kind (the frontend
  // gates both sides to ONE static bytes type; the libCall case checks
  // the kind and the pair below).
  "assert.refEqBytes": { argTypes: [null, null, BOOL, BOOL, STRING, BOOL], result: VOID },
  "assert.refEqFn": { argTypes: [null, null, BOOL, STRING, BOOL], result: VOID },
  "assert.bytesDeepEq": { argTypes: [null, null, BOOL], result: BOOL },
  // util.inspect: the error receiver is program-dependent (a builtin or
  // user error class — the error.toString precedent, null slot).
  "insp.f64": { argTypes: [F64], result: STRING },
  "insp.jsonDyn": { argTypes: [DYN], result: STRING },
  "insp.str": { argTypes: [STRING], result: STRING },
  "insp.regex": { argTypes: [REGEX], result: STRING },
  "insp.date": { argTypes: [DATE_T], result: STRING },
  "insp.buffer": { argTypes: [BYTES_U8], result: STRING },
  "insp.typed": { argTypes: [null, STRING], result: STRING },
  "insp.typedBig": { argTypes: [null, STRING], result: STRING },
  "insp.error": { argTypes: [null, F64, F64], result: STRING },
  "insp.errorx": { argTypes: [null, F64, F64, STRING], result: STRING },
  "insp.dyn": { argTypes: [DYN, F64, F64], result: STRING },
  "insp.dynS": { argTypes: [DYN, F64], result: STRING },
  "insp.dynH": { argTypes: [DYN, F64], result: STRING },
  "insp.fmtS": { argTypes: [DYN, F64], result: STRING },
  "big.str": { argTypes: [BIGINT_T, F64], result: STRING },
  "rsa.publicEncrypt": { argTypes: [DYN, DYN, F64, F64], result: BYTES_U8_T },
  "rsa.publicEncryptLabel": { argTypes: [DYN, DYN, F64, F64, DYN], result: BYTES_U8_T },
  "key.fromPkcs8": { argTypes: [BYTES_U8_T], result: KEYOBJ_T },
  "key.fromSpki": { argTypes: [BYTES_U8_T], result: KEYOBJ_T },
  "key.secretBytes": { argTypes: [BYTES_U8_T], result: KEYOBJ_T },
  "key.secretStr": { argTypes: [STRING], result: KEYOBJ_T },
  "key.dh": { argTypes: [KEYOBJ_T, KEYOBJ_T], result: BYTES_U8_T },
  "key.sign": { argTypes: [BYTES_U8_T, KEYOBJ_T], result: BYTES_U8_T },
  "key.verify": { argTypes: [BYTES_U8_T, KEYOBJ_T, BYTES_U8_T], result: BOOL },
  "key.pubRaw": { argTypes: [KEYOBJ_T], result: BYTES_U8_T },
  "key.raw": { argTypes: [KEYOBJ_T], result: BYTES_U8_T },
  "key.gen": { argTypes: [F64, BOOL], result: KEYOBJ_T },
  "key.jwkX": { argTypes: [KEYOBJ_T], result: STRING },
  "key.jwkD": { argTypes: [KEYOBJ_T], result: STRING },
  "key.isPriv": { argTypes: [KEYOBJ_T], result: BOOL },
  "key.crv": { argTypes: [KEYOBJ_T], result: STRING },
  "key.exportDer": { argTypes: [KEYOBJ_T, BOOL], result: BYTES_U8_T },
  "key.curveNamed": { argTypes: [STRING], result: F64 },
  "key.encap": { argTypes: [KEYOBJ_T, BOOL], result: BYTES_U8_T },
  "key.decap": { argTypes: [KEYOBJ_T, BYTES_U8_T], result: BYTES_U8_T },
  "key.signAsync": { argTypes: [BYTES_U8_T, KEYOBJ_T], result: { kind: "promise", inner: BYTES_U8_T } },
  "key.verifyAsync": { argTypes: [BYTES_U8_T, KEYOBJ_T, BYTES_U8_T], result: { kind: "promise", inner: BOOL } },
  "key.genAsync": { argTypes: [F64, BOOL], result: { kind: "promise", inner: KEYOBJ_T } },
  "big.add": { argTypes: [BIGINT_T, BIGINT_T], result: BIGINT_T },
  "big.sub": { argTypes: [BIGINT_T, BIGINT_T], result: BIGINT_T },
  "big.mul": { argTypes: [BIGINT_T, BIGINT_T], result: BIGINT_T },
  "big.div": { argTypes: [BIGINT_T, BIGINT_T], result: BIGINT_T },
  "big.rem": { argTypes: [BIGINT_T, BIGINT_T], result: BIGINT_T },
  "big.pow": { argTypes: [BIGINT_T, BIGINT_T], result: BIGINT_T },
  "big.shl": { argTypes: [BIGINT_T, BIGINT_T], result: BIGINT_T },
  "big.shr": { argTypes: [BIGINT_T, BIGINT_T], result: BIGINT_T },
  "big.and": { argTypes: [BIGINT_T, BIGINT_T], result: BIGINT_T },
  "big.or": { argTypes: [BIGINT_T, BIGINT_T], result: BIGINT_T },
  "big.xor": { argTypes: [BIGINT_T, BIGINT_T], result: BIGINT_T },
  "big.neg": { argTypes: [BIGINT_T], result: BIGINT_T },
  "big.not": { argTypes: [BIGINT_T], result: BIGINT_T },
  "big.cmp": { argTypes: [BIGINT_T, BIGINT_T], result: F64 },
  "big.eq": { argTypes: [BIGINT_T, BIGINT_T], result: BOOL },
  "big.fromF64": { argTypes: [F64], result: BIGINT_T },
  // ToBigInt over an UNTYPED operand — `BigInt(u)`. The typed spellings
  // stay above; this one exists because BigInt's declared parameter is
  // `bigint | boolean | number | string`, so an 'unknown' reaching it
  // has no single static arm to be coerced into first.
  "big.fromDyn": { argTypes: [DYN], result: BIGINT_T },
  "big.toBigInt": { argTypes: [DYN], result: BIGINT_T },
  "big.fromStr": { argTypes: [STRING], result: BIGINT_T },
  "big.toF64": { argTypes: [BIGINT_T], result: F64 },
  // (bits, value) — the declared argument ORDER, which is the spec's.
  "big.asIntN": { argTypes: [F64, BIGINT_T], result: BIGINT_T },
  "big.asUintN": { argTypes: [F64, BIGINT_T], result: BIGINT_T },
  // (bits, value) over checked-dynamic operands (scr_big_as_n_dyn).
  "big.asIntNDyn": { argTypes: [DYN, DYN], result: BIGINT_T },
  "big.asUintNDyn": { argTypes: [DYN, DYN], result: BIGINT_T },
  "insp.dynSpread": { argTypes: [DYN], result: STRING },
  "insp.format": { argTypes: [DYN], result: STRING },
  "insp.jsval": { argTypes: [JSVAL, F64, F64], result: STRING },
  "insp.begin": { argTypes: [F64], result: VOID },
  "insp.optsPush": { argTypes: [DYN], result: VOID },
  "insp.optsPop": { argTypes: [], result: VOID },
  "insp.customRegister": { argTypes: [DYN, DYN], result: VOID },
  "insp.customOpts": { argTypes: [DYN], result: DYN },
  "insp.customResult": { argTypes: [DYN, F64, F64], result: STRING },
  "dyn.getPrototypeOf": { argTypes: [DYN], result: DYN },
  "insp.styles": { argTypes: [], result: DYN },
  "insp.colorTable": { argTypes: [], result: DYN },
  "dyn.objectPrototype": { argTypes: [], result: DYN },
  "dyn.primPrototype": { argTypes: [F64], result: DYN },
  "dyn.primInstanceOf": { argTypes: [DYN, F64], result: BOOL },
  "http.isNativeAgent": { argTypes: [DYN, BOOL], result: BOOL },
  "https.caText": { argTypes: [DYN], result: STRING },
  "dyn.primInit": { argTypes: [DYN, DYN, F64], result: DYN },
  "dyn.unwrapPrimStr": { argTypes: [DYN], result: DYN },
  "dyn.setPrototypeOf": { argTypes: [DYN, DYN], result: DYN },
  "dyn.toObject": { argTypes: [DYN], result: DYN },
  "dyn.unwrapPrim": { argTypes: [DYN], result: DYN },
  "dyn.objectCtor": { argTypes: [], result: DYN },
  "dyn.builtinCtor": { argTypes: [F64], result: DYN },
  "insp.optDepth": { argTypes: [], result: F64 },
  "insp.shown": { argTypes: [F64], result: F64 },
  "insp.rem": { argTypes: [F64], result: F64 },
  "insp.entry": { argTypes: [STRING, BOOL], result: VOID },
  "insp.clsProps": { argTypes: [DYN, F64, F64, BOOL], result: VOID },
  // Circular references: the receiver slot is program-dependent (any
  // cycle-capable record/array/map/class type — the insp.error precedent).
  "insp.circCheck": { argTypes: [null], result: F64 },
  "insp.seenPush": { argTypes: [null], result: VOID },
  "insp.refWrap": { argTypes: [null, STRING], result: STRING },
  "insp.circular": { argTypes: [F64], result: STRING },
  "insp.key": { argTypes: [STRING], result: STRING },
  "insp.moreItems": { argTypes: [F64], result: STRING },
  "insp.end": { argTypes: [STRING, STRING, STRING, F64, BOOL, BOOL], result: STRING },
  "strdec.write": { argTypes: [STRING, F64, BYTES_U8], result: STRING },
  "strdec.next": { argTypes: [STRING, F64, BYTES_U8], result: F64 },
  "strdec.end": { argTypes: [STRING, F64], result: STRING },
  "strdec.encOf": { argTypes: [DYN], result: STRING },
  "arrlike.from": { argTypes: [DYN], result: DYN },
  "arrlike.fromRead": { argTypes: [DYN], result: DYN },
  // node:readline: the interface handle is f64; the callbacks' func types
  // are program-dependent (zero-param or (answer: string) — the emitter
  // picks the adapter), so those slots are null like child.onExit's.
  "rl.create": { argTypes: [], result: F64 },
  "rl.question": { argTypes: [F64, STRING, null], result: VOID },
  "rl.close": { argTypes: [F64], result: VOID },
  "rl.onClose": { argTypes: [F64, null], result: VOID },
  "tp.setTimeout": { argTypes: [F64], result: { kind: "promise", inner: VOID } },
  "tp.setImmediate": { argTypes: [], result: { kind: "promise", inner: VOID } },
  // timers/promises setTimeout(delay, value, options): the value is any type (its own promise inner)
  "tp.setTimeoutV": { argTypes: [F64, null, BOOL], result: { kind: "promise", inner: VOID } },
  "tp.setTimeoutVS": { argTypes: [F64, null, ABORTSIGNAL_T, BOOL], result: { kind: "promise", inner: VOID } },
  "tp.setTimeoutVoid": { argTypes: [F64, BOOL], result: { kind: "promise", inner: VOID } },
  "tp.setTimeoutVoidS": { argTypes: [F64, ABORTSIGNAL_T, BOOL], result: { kind: "promise", inner: VOID } },
  // timers/promises setInterval as an iterator: a record handle (f64) per loop.
  "tp.intervalOpen": { argTypes: [F64, BOOL], result: F64 },
  "tp.intervalOpenS": { argTypes: [F64, ABORTSIGNAL_T, BOOL], result: F64 },
  "tp.intervalNext": { argTypes: [F64], result: { kind: "promise", inner: VOID } },
  "tp.intervalClose": { argTypes: [F64], result: VOID },
  "tp.intervalCloseP": { argTypes: [F64], result: { kind: "promise", inner: VOID } },
  "tp.intervalAwaitClose": { argTypes: [F64], result: BOOL },
  "dc.channel": { argTypes: [STRING], result: F64 },
  "dc.channelDyn": { argTypes: [STRING], result: DYN },
  "dc.tracingChannelDyn": { argTypes: [STRING], result: DYN },
  "dc.boxChan": { argTypes: [F64], result: DYN },
  "dc.boxTc": { argTypes: [F64], result: DYN },
  "dc.unboxChan": { argTypes: [DYN], result: F64 },
  "dc.unboxTc": { argTypes: [DYN], result: F64 },
  "dc.subscribe": { argTypes: [STRING, DYN], result: VOID },
  "dc.unsubscribe": { argTypes: [STRING, DYN], result: BOOL },
  "dc.hasSubscribers": { argTypes: [STRING], result: BOOL },
  "dc.publish": { argTypes: [F64, DYN], result: VOID },
  "dc.chanSubscribe": { argTypes: [F64, DYN], result: VOID },
  "dc.chanUnsubscribe": { argTypes: [F64, DYN], result: BOOL },
  "dc.chanHasSubscribers": { argTypes: [F64], result: BOOL },
  "dc.chanName": { argTypes: [F64], result: STRING },
  "timers.setImmediateFnValue": { argTypes: [], result: DYN },
  "timers.setTimeoutFnValue": { argTypes: [], result: DYN },
  "timers.setIntervalFnValue": { argTypes: [], result: DYN },
  "dyn.structuredCloneFnValue": { argTypes: [], result: DYN },
  "timers.immediatePromise": { argTypes: [], result: { kind: "promise", inner: DYN } },
  "dc.tracingChannel": { argTypes: [STRING], result: F64 },
  "dc.tracingChannelOf": { argTypes: [F64, F64, F64, F64, F64], result: F64 },
  "dc.tcChannel": { argTypes: [F64, F64], result: F64 },
  "dc.tcHasSubscribers": { argTypes: [F64], result: BOOL },
  "dc.tcSubscribe": { argTypes: [F64, DYN], result: VOID },
  "dc.tcUnsubscribe": { argTypes: [F64, DYN], result: BOOL },
  "dc.tcTraceSync": { argTypes: [F64, DYN, DYN, DYN, DYN], result: DYN },
  "dc.tcTraceCallback": { argTypes: [F64, DYN, F64, DYN, DYN, DYN], result: DYN },
  "dc.tcTracePromise": { argTypes: [F64, DYN, DYN, DYN, DYN], result: { kind: "promise", inner: DYN } },
  "process.onUnhandledRejection": { argTypes: [DYN, BOOL], result: VOID },
  "process.offUnhandledRejection": { argTypes: [DYN], result: VOID },
  "process.onRejectionHandled": { argTypes: [DYN, BOOL], result: VOID },
  "process.offRejectionHandled": { argTypes: [DYN], result: VOID },
  "process.onWarning": { argTypes: [DYN], result: VOID },
  "process.offWarning": { argTypes: [DYN], result: VOID },
  "process.emitWarning": { argTypes: [DYN], result: VOID },
  "cjs.cycleLoading": { argTypes: [DYN], result: VOID },
  "cjs.cycleLoaded": { argTypes: [DYN], result: VOID },
  "util.deprecationWarn": { argTypes: [DYN], result: VOID },
  "async.awaitDyn": { argTypes: [DYN], result: DYN },
  "async.hop": { argTypes: [], result: VOID },
  // The payload-conversion memo: argument 0 is the SOURCE promise and the
  // result is the ADAPTED one, both program-dependent promise types (the
  // libCall case checks the kinds; typing them here would pin one
  // conversion). Argument 1 is the lowerer's adapter id.
  "promise.adaptHas": { argTypes: [null, F64], result: BOOL },
  "promise.adaptGet": { argTypes: [null, F64], result: VOID },
  "promise.adaptPut": { argTypes: [null, F64, null], result: VOID },
  "promise.claim": { argTypes: [null, F64, null], result: VOID },
  "promise.asDyn": { argTypes: [null, F64, null], result: VOID },
  "promise.asTyped": { argTypes: [null, F64, null, F64], result: VOID },
  "promise.payloadF64": { argTypes: [null], result: F64 },
  "promise.payloadBool": { argTypes: [null], result: BOOL },
  "promise.payloadStr": { argTypes: [null], result: VOID },
  "promise.payloadRef": { argTypes: [null], result: VOID },
  "als.new": { argTypes: [], result: F64 },
  "als.get": { argTypes: [F64], result: DYN },
  "als.run": { argTypes: [F64, DYN, DYN, DYN], result: DYN },
  "als.exitRun": { argTypes: [F64, DYN, DYN], result: DYN },
  "als.enterWith": { argTypes: [F64, DYN], result: VOID },
  "als.disable": { argTypes: [F64], result: VOID },
  "dc.chanBindStore": { argTypes: [F64, F64, DYN], result: VOID },
  "dc.chanUnbindStore": { argTypes: [F64, F64], result: BOOL },
  "dc.chanRunStores": { argTypes: [F64, DYN, DYN, DYN, DYN], result: DYN },
  "number.isFinite": { argTypes: [F64], result: BOOL },
  "number.isNaN": { argTypes: [F64], result: BOOL },
  "number.isInteger": { argTypes: [F64], result: BOOL },
  "number.isSafeInteger": { argTypes: [F64], result: BOOL },
  "date.now": { argTypes: [], result: F64 },
  "opaque.promiseCtor": { argTypes: [], result: { kind: "opaque", name: "PromiseConstructor" } },
  "date.toISOString": { argTypes: [F64], result: STRING },
  "date.parseGetTime": { argTypes: [STRING], result: F64 },
  "date.utc": { argTypes: [F64, F64, F64, F64, F64, F64, F64], result: F64 },
  "date.getHours": { argTypes: [F64], result: F64 },
  "date.new": { argTypes: [F64], result: DATE_T },
  "date.newParts": { argTypes: [F64, F64, F64, F64, F64, F64, F64], result: DATE_T },
  "date.set": { argTypes: [DATE_T, F64, F64, F64, F64, F64, F64], result: F64 },
  "date.newStr": { argTypes: [STRING], result: DATE_T },
  "date.value": { argTypes: [DATE_T], result: F64 },
  "date.getUTCFullYear": { argTypes: [F64], result: F64 },
  "date.getUTCMonth": { argTypes: [F64], result: F64 },
  "date.getUTCDate": { argTypes: [F64], result: F64 },
  "date.getUTCHours": { argTypes: [F64], result: F64 },
  "date.getUTCMinutes": { argTypes: [F64], result: F64 },
  "date.getUTCSeconds": { argTypes: [F64], result: F64 },
  "date.getUTCMilliseconds": { argTypes: [F64], result: F64 },
  "date.getUTCDay": { argTypes: [F64], result: F64 },
  "date.localTime": { argTypes: [F64], result: F64 },
  "date.tzOffset": { argTypes: [F64], result: F64 },
  "date.toString": { argTypes: [F64], result: STRING },
  "date.format": { argTypes: [F64, F64], result: STRING },
  "date.formatOpts": { argTypes: [F64, F64, STRING, arrayOf(STRING)], result: STRING },
  "date.formatOptsDyn": { argTypes: [F64, F64, STRING, DYN], result: STRING },
  "bytes.jsString": { argTypes: [BYTES_U8], result: STRING },
  "text.decode": { argTypes: [BYTES_U8], result: STRING },
  "text.encoder": { argTypes: [], result: STRING },
  "text.decoder": { argTypes: [], result: STRING },
  "text.decoderOpt": { argTypes: [F64], result: STRING },
  "text.decoderNamed": { argTypes: [STRING, F64], result: STRING },
  "text.decoderNew": { argTypes: [STRING, F64], result: STRING },
  "text.decodeState": { argTypes: [STRING, null, F64], result: STRING },
  "text.decodeStateDyn": { argTypes: [STRING, DYN, F64], result: STRING },
  "text.decodeEnd": { argTypes: [STRING, F64], result: STRING },
  "text.decodeFresh": { argTypes: [STRING, F64, null], result: STRING },
  "text.decodeFreshDyn": { argTypes: [STRING, F64, DYN], result: STRING },
  "text.codecEncoding": { argTypes: [STRING], result: STRING },
  "text.decodeOpt": { argTypes: [STRING, BYTES_U8], result: STRING },
  "text.decodeOptDyn": { argTypes: [STRING, DYN], result: STRING },
  "text.decodeView": { argTypes: [STRING, null], result: STRING },
  "text.decoderFatal": { argTypes: [STRING], result: BOOL },
  "text.decoderIgnoreBOM": { argTypes: [STRING], result: BOOL },
  "fs.mkdirRecursiveSync": { argTypes: [STRING], result: VOID },
  "fs.rmOptsSync": { argTypes: [STRING, BOOL, BOOL], result: VOID },
  "fs.rmRetrySync": { argTypes: [STRING, BOOL, BOOL, F64, F64], result: VOID },
  "fs.mkdtempSync": { argTypes: [STRING], result: STRING },
  "fs.accessSync": { argTypes: [STRING, F64], result: VOID },
  "fs.readFdSync": { argTypes: [F64, STRING], result: STRING },
  "fs.readFdSyncBytes": { argTypes: [F64], result: BYTES_U8 },
  "process.isTTY": { argTypes: [F64], result: BOOL },
  // Like process.envGet: the result is the module's interned
  // `number | undefined` union — checked by arms in the libCall case.
  "process.columns": { argTypes: [F64], result: VOID },
  "process.stdinDestroy": { argTypes: [], result: VOID },
  "process.stdinSetRawMode": { argTypes: [BOOL], result: VOID },
  // Arg 0 is a packed f64[] OR a bytes value (the spread-typed-array
  // form) — checked in the libCall case.
  "string.fromCharCode": { argTypes: [null], result: STRING },
  "string.lastIndexOf": { argTypes: [STRING, STRING], result: F64 },
  "string.replaceStr": { argTypes: [STRING, STRING, STRING, BOOL], result: STRING },
  "string.raw": { argTypes: [arrayOf(STRING), arrayOf(STRING)], result: STRING },
};

/** True for an object type naming a runtime-provided error class. */
function isBuiltinErrorObject(t: IrType): boolean {
  return t.kind === "object" && RUNTIME_ERROR_CLASSES.has(t.className);
}

export interface IrValidationError {
  message: string;
  loc: SrcLoc;
}

/** The type a CALL SITE (or function value) receives from a module
 * function: an async body's returnType is the promise's INNER type, so
 * calls and closures over it see Promise<T>; a generator body's is the
 * TReturn channel, so call sites see the generator type. The one place
 * the body/call-site split is spelled out in the validator. */
function callSiteReturnType(fn: IrFunction): IrType {
  // ORDER MATTERS: an async generator sets BOTH flags, and its call sites
  // receive the generator object, not a promise. Testing async first would
  // hand them Promise<TReturn>.
  if (fn.generator !== undefined) {
    const kind = fn.async ? ("asyncGenerator" as const) : ("generator" as const);
    return { kind, yieldT: fn.generator.yieldT, retT: fn.returnType, nextT: fn.generator.nextT };
  }
  if (fn.async) return { kind: "promise", inner: fn.returnType };
  return fn.returnType;
}

/** IR type carried by one native FFI marshalling class. Integer classes
 * are represented as f64 inside scriptc and narrow only at the C edge. */
function ffiClassType(cls: string): IrType {
  switch (cls) {
    case "bool":
      return BOOL;
    case "string":
      return STRING;
    case "bytes":
      return BYTES_U8;
    case "void":
      return VOID;
    default:
      return F64;
  }
}

/** A captured local that is not boxed is held BY VALUE by its closures (ir/capture-by-value.ts): only the two reference kinds the
 * closure core can release from a tagged slot. */
function byValueCapturable(t: { kind: string }): boolean {
  return t.kind === "dyn" || t.kind === "func" || t.kind === "object";
}

export function validateModule(mod: IrModule): IrValidationError[] {
  const errors: IrValidationError[] = [];
  const functionsByName = new Map<string, IrFunction>();
  for (const fn of mod.functions) {
    if (functionsByName.has(fn.name)) {
      errors.push({ message: `duplicate function "${fn.name}"`, loc: fn.loc });
    }
    // async + generator IS the async-generator discriminator; it used to
    // be an error here because the pair had no lowering. What must still
    // never happen is an async-generator function whose yields are not
    // marked async (or the reverse): the two would disagree about which
    // runtime yield helper to emit, and the disagreement is silent.
    // (The yieldExpr walk that enforces the flag pairing lives in
    // checkExpr, where the per-function expression walk already runs.)
    functionsByName.set(fn.name, fn);
  }
  const ffiByName = new Map<string, NonNullable<IrModule["ffiImports"]>[number]>();
  const ffiSymbols = new Set<string>();
  const moduleLoc: SrcLoc = { file: mod.sourceFile, start: 0, end: 0 };
  for (const entry of mod.ffiImports ?? []) {
    if (ffiByName.has(entry.name)) {
      errors.push({ message: `duplicate FFI binding "${entry.name}"`, loc: moduleLoc });
    }
    if (ffiSymbols.has(entry.symbol)) {
      errors.push({ message: `duplicate FFI symbol "${entry.symbol}"`, loc: moduleLoc });
    }
    ffiByName.set(entry.name, entry);
    ffiSymbols.add(entry.symbol);
  }
  // The lib section (library mode): every mapped function exists, is
  // synchronous, and its IR signature fits the declared marshalling
  // classes — the SC4xxx refusals ran before this landed on the module, so
  // a violation here is a compiler bug like any other validation error.
  if (mod.lib !== undefined) {
    const entryLoc: SrcLoc = { file: mod.sourceFile, start: 0, end: 0 };
    for (const e of mod.lib.exports) {
      const fn = functionsByName.get(e.fnName);
      if (!fn) {
        errors.push({ message: `library export "${e.symbol}": missing function "${e.fnName}"`, loc: entryLoc });
        continue;
      }
      if (fn.async === true || fn.generator !== undefined) {
        errors.push({ message: `library export "${e.symbol}": "${e.fnName}" is async/generator`, loc: fn.loc });
      }
      if (fn.captures !== undefined) {
        errors.push({ message: `library export "${e.symbol}": "${e.fnName}" captures an environment`, loc: fn.loc });
      }
      if (fn.params.length !== e.params.length) {
        errors.push({
          message: `library export "${e.symbol}": ${e.params.length} marshalling classes over ${fn.params.length} params`,
          loc: fn.loc,
        });
        continue;
      }
      const fits = (cls: string, t: IrType): boolean =>
        cls === "bool"
          ? t.kind === "bool"
          : cls === "string"
            ? t.kind === "string"
            : cls === "bytes"
              ? t.kind === "bytes" && t.elem === "u8"
              : t.kind === "f64"; // f64 + the integer plumbing classes
      e.params.forEach((cls, i) => {
        if (!fits(cls, fn.params[i]!.type)) {
          errors.push({
            message: `library export "${e.symbol}": param ${i} class "${cls}" over IR type "${fn.params[i]!.type.kind}"`,
            loc: fn.loc,
          });
        }
      });
      if (e.returns === "void" ? fn.returnType.kind !== "void" : !fits(e.returns, fn.returnType)) {
        errors.push({
          message: `library export "${e.symbol}": return class "${e.returns}" over IR type "${fn.returnType.kind}"`,
          loc: fn.loc,
        });
      }
    }
    if (!functionsByName.has(mod.entry)) {
      errors.push({ message: `library module missing its entry function "${mod.entry}"`, loc: entryLoc });
    }
  }
  const classesByName = new Map<string, IrClassDef>();
  for (const cls of mod.classes ?? []) {
    if (classesByName.has(cls.name)) {
      errors.push({ message: `duplicate class "${cls.name}"`, loc: cls.loc });
    }
    classesByName.set(cls.name, cls);
    const seen = new Set<string>();
    for (const f of cls.fields) {
      if (seen.has(f.name)) {
        errors.push({ message: `class ${cls.name}: duplicate field "${f.name}"`, loc: cls.loc });
      }
      seen.add(f.name);
      if (isUnitType(f.type)) {
        errors.push({ message: `class ${cls.name}: field "${f.name}" is ${f.type.kind}`, loc: cls.loc });
      }
    }
    // Constructor presence is checked at `new` sites (below): a class kept
    // only for its layout/type (reachability never constructs it) carries
    // no constructor function, and that is fine — nothing calls it.
    // ABSTRACT entries are declarations without bodies by definition — no
    // module function exists for them (and must not).
    for (const m of cls.abstractMethods ?? []) {
      if (!cls.methods?.includes(m)) {
        errors.push({ message: `class ${cls.name}: abstract method "${m}" not in methods`, loc: cls.loc });
      }
      if (functionsByName.has(`%${cls.name}.${m}`)) {
        errors.push({ message: `class ${cls.name}: abstract method "${m}" has a function`, loc: cls.loc });
      }
    }
    for (const m of cls.methods ?? []) {
      if (cls.abstractMethods?.includes(m)) continue;
      if (!functionsByName.has(`%${cls.name}.${m}`)) {
        errors.push({ message: `class ${cls.name}: missing method function "${m}"`, loc: cls.loc });
      }
    }
  }
  // Hierarchy invariants: bases exist, the graph is acyclic, and every
  // derived class's field list starts with its base's EXACTLY (the prefix
  // layout that makes upcasts pointer reinterprets).
  //
  // "Exactly" is POSITION and TYPE. Exactly ONE name difference is
  // admitted, and it is the one thing the check was never protecting: a
  // class that routed its own `code` declaration onto ScrError's inherited
  // slot (lower-classes.ts) names that slot `code` rather than `%code` in
  // its own layout. Same index, same string type, same memory — the
  // reinterpret is untouched, because a reinterpret is positional and no
  // upcast has ever consulted a field NAME. The rename is what lets one JS
  // property answer through both the subclass's field paths and the
  // `%Error` view's error.code libCall, instead of the two naming
  // different slots and the view answering undefined.
  for (const cls of mod.classes ?? []) {
    if (cls.base === undefined) continue;
    const base = classesByName.get(cls.base);
    if (!base) {
      errors.push({ message: `class ${cls.name}: undeclared base "${cls.base}"`, loc: cls.loc });
      continue;
    }
    const seen = new Set<string>([cls.name]);
    for (let c: IrClassDef | undefined = base; c; c = c.base !== undefined ? classesByName.get(c.base) : undefined) {
      if (seen.has(c.name)) {
        errors.push({ message: `class ${cls.name}: cyclic extends chain`, loc: cls.loc });
        break;
      }
      seen.add(c.name);
    }
    if (
      cls.fields.length < base.fields.length ||
      base.fields.some(
        (f, i) =>
          !(cls.fields[i]!.name === f.name || (f.name === "%code" && cls.fields[i]!.name === "code")) ||
          !typeEquals(cls.fields[i]!.type, f.type),
      )
    ) {
      errors.push({
        message: `class ${cls.name}: fields are not a layout extension of base "${cls.base}"`,
        loc: cls.loc,
      });
    }
  }
  // Generic-class instantiations: the named FAMILY exists and is a proper
  // ancestor (the class object's interval is read off it — see IrClassDef).
  for (const cls of mod.classes ?? []) {
    if (cls.genericOf === undefined) continue;
    const family = classesByName.get(cls.genericOf);
    if (!family) {
      errors.push({ message: `class ${cls.name}: undeclared generic family "${cls.genericOf}"`, loc: cls.loc });
      continue;
    }
    let ancestor = false;
    const seen = new Set<string>();
    for (let c = cls.base !== undefined ? classesByName.get(cls.base) : undefined; c && !seen.has(c.name); c = c.base !== undefined ? classesByName.get(c.base) : undefined) {
      seen.add(c.name);
      if (c.name === cls.genericOf) {
        ancestor = true;
        break;
      }
    }
    if (!ancestor) {
      errors.push({ message: `class ${cls.name}: generic family "${cls.genericOf}" is not an ancestor`, loc: cls.loc });
    }
  }
  const noLoc: SrcLoc = { file: mod.sourceFile, start: 0, end: 0 };
  const recordsById = new Map<string, IrRecordShape>();
  for (const rec of mod.records ?? []) {
    if (recordsById.has(rec.id)) {
      errors.push({ message: `duplicate record shape "${rec.id}"`, loc: noLoc });
    }
    recordsById.set(rec.id, rec);
    const seen = new Set<string>();
    for (const f of rec.fields) {
      if (seen.has(f.name)) {
        errors.push({ message: `record ${rec.id}: duplicate field "${f.name}"`, loc: noLoc });
      }
      seen.add(f.name);
      // Unit kinds (undefinedT/nullT) exist only as union arms — a BARE
      // unit field is as malformed as a void one. dyn fields are VALID
      // (`[string, unknown]` entries tuples, `{ v: unknown }` records):
      // the slot holds a dyn value with the overflow map's plumbing.
      if (
        f.type.kind === "void" || f.type.kind === "jsval" ||
        isUnitType(f.type)
      ) {
        errors.push({ message: `record ${rec.id}: field "${f.name}" is ${f.type.kind}`, loc: noLoc });
      }
      if (f.type.kind === "record" && !new Set((mod.records ?? []).map((r) => r.id)).has(f.type.shapeId)) {
        errors.push({
          message: `record ${rec.id}: field "${f.name}" references undeclared shape "${f.type.shapeId}"`,
          loc: noLoc,
        });
      }
    }
    // Canonical order is the shape's identity — enforce it.
    const sorted = [...rec.fields].map((f) => f.name).sort();
    if (rec.fields.some((f, i) => f.name !== sorted[i])) {
      errors.push({ message: `record ${rec.id}: fields are not in canonical (sorted) order`, loc: noLoc });
    }
    // Tuple shapes carry exactly the positional fields "0".."n-1" (arity =
    // field count) — anything else has no honest index/JSON story.
    if (rec.tuple) {
      const names = new Set(rec.fields.map((f) => f.name));
      if (
        rec.fields.length === 0 ||
        names.size !== rec.fields.length ||
        [...Array(rec.fields.length).keys()].some((i) => !names.has(String(i)))
      ) {
        errors.push({ message: `record ${rec.id}: tuple fields are not "0".."${rec.fields.length - 1}"`, loc: noLoc });
      }
      if (rec.indexValue) {
        errors.push({ message: `record ${rec.id}: a tuple cannot carry an index signature`, loc: noLoc });
      }
    }
    // Index-signature shapes: the overflow value type is fenced to the map
    // VALUE kinds plus dyn (`unknown` signatures) — isSupportedIndexValue.
    if (rec.indexValue && !isSupportedIndexValue(rec.indexValue)) {
      errors.push({
        message: `record ${rec.id}: index-signature value type ${rec.indexValue.kind} is unsupported`,
        loc: noLoc,
      });
    }
  }
  const unionsById = new Map<string, IrUnionDef>();
  for (const u of mod.unions ?? []) {
    if (unionsById.has(u.id)) {
      errors.push({ message: `duplicate union "${u.id}"`, loc: noLoc });
    }
    unionsById.set(u.id, u);
    if (u.arms.length < 2) {
      errors.push({ message: `union ${u.id}: fewer than 2 arms`, loc: noLoc });
    }
    u.arms.forEach((arm, i) => {
      // The unit kinds (undefinedT/nullT) are valid arms — union membership
      // is the ONLY place they may appear; void/union/map/dyn/jsval
      // stay out (a map arm is the container `instanceof Map` tests, so a
      // map is an arm, never a union of its own). Func, set and map arms
      // are valid beside any sibling, in any number: typeof "function",
      // `instanceof Set` and `instanceof Map` are the narrowing tests (over
      // a union, the tag compare — an OR when several arms share the
      // constructor), and members of several same-constructor arms
      // dispatch on the tag (lowerUnionContainerDispatch).
      if (arm.kind === "void" || arm.kind === "union" || arm.kind === "dyn" || arm.kind === "jsval" || ((arm.kind === "generator" || arm.kind === "asyncGenerator") && iterableSourceArms(u.arms) === null)) {
        errors.push({ message: `union ${u.id}: arm ${i} is ${arm.kind}`, loc: noLoc });
      }
      if (arm.kind === "record" && !recordsById.has(arm.shapeId)) {
        errors.push({
          message: `union ${u.id}: arm ${i} references undeclared shape "${arm.shapeId}"`,
          loc: noLoc,
        });
      }
      // classval arms may name UNDECLARED classes: the payload emits as
      // the class-independent `ScrClassObj *` (see the namesUndeclared
      // backstop below) — a fenced class's value slot is inert-but-valid.
      for (let j = i + 1; j < u.arms.length; j++) {
        if (typeEquals(arm, u.arms[j]!)) {
          errors.push({ message: `union ${u.id}: arms ${i} and ${j} are identical`, loc: noLoc });
        }
      }
    });
  }
  const globalsById = new Map((mod.globals ?? []).map((g) => [g.id, g]));
  // Every class an emitted type slot names as an OBJECT type must be
  // DECLARED: the emitter writes the class's own struct type and typed
  // retain/release calls for such slots, so an unregistered class there
  // is invalid C waiting to happen (the compile-C escape family — a JS
  // class whose collection fenced, with the object-typed slot left
  // behind; run() prunes the dead ones, and this is the backstop that
  // turns any live escape into an ICE instead of a clang error). CLASSVAL
  // types are exempt: every class value emits as the one class-independent
  // `ScrClassObj *` (constructing/dispatching through it re-resolves the
  // class and carries its own lowering-time fence), so a classval naming
  // a fenced class is inert-but-valid storage, the honest leftovers of a
  // runtime-fenced declaration.
  const namesUndeclared = (t: IrType, seen: Set<string>): string | null => {
    switch (t.kind) {
      case "object":
        return classesByName.has(t.className) ? null : t.className;
      case "array":
      case "set":
        return namesUndeclared(t.elem, seen);
      case "map":
        return namesUndeclared(t.key, seen) ?? namesUndeclared(t.value, seen);
      case "promise":
        return namesUndeclared(t.inner, seen);
      case "generator":
      case "asyncGenerator":
        return (
          namesUndeclared(t.yieldT, seen) ??
          namesUndeclared(t.retT, seen) ??
          namesUndeclared(t.nextT, seen)
        );
      case "func":
        for (const p of t.params) {
          const hit = namesUndeclared(p, seen);
          if (hit) return hit;
        }
        return namesUndeclared(t.ret, seen);
      case "record": {
        if (seen.has(t.shapeId)) return null;
        seen.add(t.shapeId);
        const rec = recordsById.get(t.shapeId);
        if (!rec) return null; // its own undeclared-shape check reports
        if (rec.indexValue) {
          const hit = namesUndeclared(rec.indexValue, seen);
          if (hit) return hit;
        }
        for (const f of rec.fields) {
          const hit = namesUndeclared(f.type, seen);
          if (hit) return hit;
        }
        return null;
      }
      case "union": {
        if (seen.has(t.unionId)) return null;
        seen.add(t.unionId);
        const def = unionsById.get(t.unionId);
        if (!def) return null;
        for (const a of def.arms) {
          const hit = namesUndeclared(a, seen);
          if (hit) return hit;
        }
        return null;
      }
      default:
        return null;
    }
  };
  for (const g of mod.globals ?? []) {
    if (isUnitType(g.type)) {
      errors.push({ message: `global "${g.name}" has bare unit type ${g.type.kind}`, loc: noLoc });
    }
    if (!g.id.startsWith("%g.")) {
      errors.push({
        message: `global "${g.name}" id "${g.id}" outside the %g. namespace`,
        loc: { file: mod.sourceFile, start: 0, end: 0 },
      });
    }
    const undeclared = namesUndeclared(g.type, new Set());
    if (undeclared !== null) {
      errors.push({
        message: `global "${g.name}" names undeclared class "${undeclared}"`,
        loc: noLoc,
      });
    }
  }
  // The same backstop over class LAYOUTS: a field typed by an undeclared
  // class emits that class's struct type and release call into the TU —
  // the exact invalid-C escape the global check catches, one level deeper
  // (the anonymous-CJS-export shape reached emission through a class
  // FIELD, never a global). Function locals and returns stay UNCHECKED:
  // a local typed by an uncollected class is a pinned-valid module state
  // (the runtime-fenced-JS-class story — captured locals emit inert
  // trapping boxes; see boxNewC's uncollected-class placeholder), where a
  // field slot embeds the raw struct pointer and has no degradation.
  for (const cls of mod.classes ?? []) {
    for (const f of cls.fields) {
      const undeclared = namesUndeclared(f.type, new Set());
      if (undeclared !== null) {
        errors.push({
          message: `class ${cls.name}: field "${f.name}" names undeclared class "${undeclared}"`,
          loc: cls.loc,
        });
      }
    }
  }
  for (const fn of mod.functions) {
    validateFunction(
      fn,
      functionsByName,
      ffiByName,
      classesByName,
      recordsById,
      unionsById,
      globalsById,
      errors,
    );
  }
  return errors;
}

/** Names the CAUSE behind the worst-shaped failure this validator can report.
 *
 * A class method is emitted as the module function `%C.m`, and module assembly
 * PRUNES both the function and the def's method entry unless the lowering of a
 * call site noted an edge for it (L.noteEdge). Miss that call and nothing
 * complains where the mistake is: the method vanishes quietly and the build dies
 * here instead, at a call to a name that looks like it should obviously exist,
 * with no clue that reachability removed it.
 *
 * So when the callee spells `%C.m` for a class the module DOES carry, say that.
 * lastIndexOf is deliberate: namespaced classes hoist under dotted names, so
 * `%ns.C.m` has to split into `ns.C` and `m`. */
function prunedMethodHint(callee: string, classes: Map<string, IrClassDef>): string {
  if (!callee.startsWith("%")) return "";
  const dot = callee.lastIndexOf(".");
  if (dot < 2) return "";
  const cls = callee.slice(1, dot);
  const method = callee.slice(dot + 1);
  const def = classes.get(cls);
  if (def === undefined || (def.methods ?? []).includes(method)) return "";
  return (
    ` (class "${cls}" is emitted but carries no method "${method}":` +
    " reachability pruned it because no call site noted an edge for it)"
  );
}

/** canDynCheckTo's memos for one validateModule call, keyed on its record table (made once per call, never written afterwards): the
 * validator asks about the same large types at thousands of dynCheck nodes. */
const dynCheckMemos = new WeakMap<Map<string, IrRecordShape>, DynCheckMemo>();
function dynCheckMemoOf(records: Map<string, IrRecordShape>): DynCheckMemo {
  let memo = dynCheckMemos.get(records);
  if (memo === undefined) dynCheckMemos.set(records, (memo = { jsonSafe: new Map(), nested: new Map() }));
  return memo;
}

/** canDynCheckTo through those memos. SCRIPTC_CHECK_DYNCHECK_MEMO=1 recomputes every answer served without them and throws on a
 * difference; =plant also inverts every kept entry after each call, a stale memo that check has to catch. */
function keptCanDynCheckTo(t: IrType, records: Map<string, IrRecordShape>, unions: Map<string, IrUnionDef>): boolean {
  const getRecord = (id: string) => records.get(id);
  const getUnion = (id: string) => unions.get(id);
  const memo = dynCheckMemoOf(records);
  const kept = canDynCheckTo(t, getRecord, getUnion, undefined, memo);
  const mode = process.env.SCRIPTC_CHECK_DYNCHECK_MEMO;
  if (mode === undefined) return kept;
  if (kept !== canDynCheckTo(t, getRecord, getUnion)) throw new Error(`stale canDynCheckTo memo: kept ${kept} for ${typeKey(t)}`);
  if (mode === "plant") for (const m of [memo.jsonSafe, memo.nested]) for (const [k, v] of m) m.set(k, !v);
  return kept;
}

function validateFunction(
  fn: IrFunction,
  functions: Map<string, IrFunction>,
  ffiByName: Map<string, NonNullable<IrModule["ffiImports"]>[number]>,
  classes: Map<string, IrClassDef>,
  records: Map<string, IrRecordShape>,
  unions: Map<string, IrUnionDef>,
  globals: Map<string, IrGlobal>,
  errors: IrValidationError[],
): void {
  const locals = new Map(fn.locals.map((l) => [l.id, l]));
  const err = (message: string, loc: SrcLoc) =>
    errors.push({ message: `in ${fn.name}: ${message}`, loc });

  const asyncCaches = [
    ["asyncCacheGlobal", fn.asyncCacheGlobal],
    ["asyncCycleCacheGlobal", fn.asyncCycleCacheGlobal],
  ] as const;
  for (const [field, cacheId] of asyncCaches) {
    if (cacheId === undefined) continue;
    if (fn.async !== true) {
      err(`an ${field} is only valid on an async function`, fn.loc);
    }
    if (fn.params.length !== 0 || (fn.captures?.length ?? 0) !== 0) {
      err("a cached async function must have no parameters or captures", fn.loc);
    }
    const cache = globals.get(cacheId);
    if (cache === undefined) {
      err(`async cache names undeclared global "${cacheId}"`, fn.loc);
    } else {
      const expected: IrType = { kind: "promise", inner: fn.returnType };
      if (!typeEquals(cache.type, expected)) {
        err(
          `async cache global "${cacheId}" has type ${typeKey(cache.type)}, expected ${typeKey(expected)}`,
          fn.loc,
        );
      }
      if (!cache.mutable) {
        err(`async cache global "${cacheId}" is immutable`, fn.loc);
      }
    }
  }
  if (fn.asyncCycleCacheGlobal !== undefined && fn.asyncCacheGlobal === undefined) {
    err("an asyncCycleCacheGlobal requires a module asyncCacheGlobal", fn.loc);
  }

  // The class graph's two questions (upcast/downcast/instanceOf/virtualCall
  // legality): strict-descendant tests over the base links, and hierarchy
  // membership (a class that extends or is extended).
  const isStrictSubclass = (sub: string, sup: string): boolean => {
    for (
      let c = classes.get(sub);
      c?.base !== undefined;
      c = classes.get(c.base)
    ) {
      if (c.base === sup) return true;
    }
    return false;
  };
  const hierarchy = new Set<string>();
  for (const c of classes.values()) {
    if (c.base !== undefined) {
      hierarchy.add(c.name);
      hierarchy.add(c.base);
    }
    // The runtime emitter class is ALWAYS a hierarchy member: ScrEmitter
    // carries its vtable word even with no subclass in the program.
    if (c.name === RUNTIME_EMITTER_CLASS) hierarchy.add(c.name);
  }

  // Unit kinds live only inside unions: a bare-unit local, param, or
  // return type is frontend breakage (mapType never produces them).
  for (const l of fn.locals) {
    if (isUnitType(l.type)) err(`local "${l.name}" has bare unit type ${l.type.kind}`, fn.loc);
  }
  if (isUnitType(fn.returnType)) {
    err(`return type is bare unit type ${fn.returnType.kind}`, fn.loc);
  }
  // Caught (catch-binding) values are local-only by construction: they can
  // never be parameters, returns, or captures (the frontend fences every
  // escape; a caught anywhere else is frontend breakage).
  if (fn.returnType.kind === "caught") err("return type is caught", fn.loc);
  for (const p of fn.params) {
    if (!locals.has(p.localId)) {
      err(`param "${p.name}" has no local entry "${p.localId}"`, fn.loc);
    }
    if (p.type.kind === "caught") err(`param "${p.name}" is caught-typed`, fn.loc);
  }
  for (const c of fn.captures ?? []) {
    const local = locals.get(c.localId);
    if (!local) err(`capture "${c.name}" has no local entry "${c.localId}"`, fn.loc);
    else if (!local.boxed && !byValueCapturable(local.type)) err(`capture local "${c.localId}" is not boxed`, fn.loc);
    if (c.type.kind === "caught") err(`capture "${c.name}" is caught-typed`, fn.loc);
  }

  const expectType = (expr: IrExpr, want: IrType, what: string) => {
    if (!typeEquals(expr.type, want)) {
      // Same-kind mismatches (func vs func, record vs record) would be
      // unreadable as bare kinds — the structural keys show WHERE the two
      // types diverge.
      const detail =
        want.kind === expr.type.kind ? ` (expected ${typeKey(want)}, got ${typeKey(expr.type)})` : "";
      err(`${what}: expected ${want.kind}, got ${expr.type.kind}${detail}`, expr.loc);
    }
  };

  /** Union arms a truthiness helper can answer: units (false), scalars and
   * strings (per-value), ref kinds (always true), jsval (the engine
   * answers). dyn/caught arms have no ToBoolean — the frontend fences them
   * before emitting toBool/logical over the union. */
  const checkTruthyUnion = (unionId: string, loc: SrcLoc) => {
    const def = unions.get(unionId);
    if (!def) {
      err(`truthiness of unknown union ${unionId}`, loc);
      return;
    }
    for (const arm of def.arms) {
      if (arm.kind === "dyn" || arm.kind === "caught" || arm.kind === "void") {
        err(`truthiness of union with ${arm.kind} arm`, loc);
      }
    }
  };

  // Optional chains open a binding scope: chainRecv is valid only inside
  // the body of the optChain whose id it names.
  const activeChains = new Map<string, IrType>();

  function checkExpr(e: IrExpr): void {
    switch (e.kind) {
      case "numLit":
        // ±Infinity and NaN are real literals (the globals
        // `Infinity`/`NaN`, Number constants) — both backends spell them
        // (INFINITY/NAN macros in C, bit-encoded f64 in LLVM).
        // procStream is the ONE non-f64 numLit: process.stdout/stderr as
        // first-class values mint the stream's fd (1/2) as the scalar —
        // the prefixStream idiom.
        if (e.type.kind !== "f64" && !(e.type.kind === "procStream" && (e.value === 1 || e.value === 2))) {
          err("numLit must be f64", e.loc);
        }
        break;
      case "strLit":
        if (e.type.kind !== "string") err("strLit must be string", e.loc);
        break;
      case "bigLit":
        if (e.type.kind !== "bigint") err("bigLit must be bigint", e.loc);
        break;
      case "boolLit":
        if (e.type.kind !== "bool") err("boolLit must be bool", e.loc);
        break;
      case "unitLit":
        // Reachable only for a unitLit OUTSIDE a unionWrap (the wrap case
        // validates its unit value inline) — unit types have no standalone
        // runtime value, so a bare one is frontend breakage.
        err(`bare unitLit '${e.unit}' outside a unionWrap`, e.loc);
        break;
      case "varRef": {
        const binding = locals.get(e.localId) ?? globals.get(e.localId);
        if (!binding) err(`varRef to undeclared local/global "${e.localId}"`, e.loc);
        else if (e.nullTest) {
          if (e.type.kind !== "bool") err(`varRef nullTest must be bool, got ${e.type.kind}`, e.loc);
          if (!isRefCounted(binding.type)) err(`varRef nullTest on non-pointer binding "${e.localId}"`, e.loc);
        } else if (!typeEquals(binding.type, e.type)) {
          err(`varRef "${e.localId}" type ${e.type.kind} != binding ${binding.type.kind}`, e.loc);
        }
        break;
      }
      case "bin": {
        checkExpr(e.left);
        checkExpr(e.right);
        const isEq = e.op === "===" || e.op === "!==";
        if (isEq && e.left.type.kind === "func") {
          // Function identity tolerates DIFFERING static signatures (the
          // compare is pointer equality; tsc gates the overlap).
          if (e.right.type.kind !== "func") {
            err(`bin ${e.op} on functions: right operand is ${e.right.type.kind}`, e.loc);
          }
        } else if (isEq && e.left.type.kind === "classval") {
          // Class identity tolerates DIFFERING static classes like
          // function identity does signatures: one immortal object per
          // class, one pointer compare (tsc gates the overlap).
          if (e.right.type.kind !== "classval") {
            err(`bin ${e.op} on class values: right operand is ${e.right.type.kind}`, e.loc);
          }
        } else if (
          isEq &&
          (e.left.type.kind === "array" ||
            e.left.type.kind === "map" ||
            e.left.type.kind === "set" ||
            e.left.type.kind === "object" ||
            e.left.type.kind === "record" ||
            // Symbol identity IS pointer identity (the frontend's rule).
            e.left.type.kind === "symbol" ||
            e.left.type.kind === "bytes" ||
            e.left.type.kind === "promise" ||
            // The abort pair and Event: one handle per signal/controller/event.
            e.left.type.kind === "webStream" ||
            e.left.type.kind === "webReader" ||
            e.left.type.kind === "abortSignal" ||
            e.left.type.kind === "abortController" ||
            e.left.type.kind === "event" ||
            // Runtime handles are objects to === (one handle per socket/
            // request — pointer identity is JS's object equality).
            DYN_HANDLE_KINDS.has(e.left.type.kind))
        ) {
          // Reference identity: both operands must be the same ref type.
          // Maps, sets and arrays are one runtime representation whatever their element types: two of the SAME kind compare by pointer even when the
          // element types differ (tsc admits the overlap), exactly like function and class identity above.
          const sameContainerKind =
            (e.left.type.kind === "map" || e.left.type.kind === "set" || e.left.type.kind === "array") && e.left.type.kind === e.right.type.kind;
          if (!sameContainerKind && !typeEquals(e.left.type, e.right.type)) {
            err(`bin ${e.op} on references: operand types differ`, e.loc);
          }
        } else if (isEq && e.left.type.kind === "bool") {
          // bool === bool: a plain value compare.
          expectType(e.right, { kind: "bool" }, `bin ${e.op} right`);
        } else {
          expectType(e.left, { kind: "f64" }, `bin ${e.op} left`);
          expectType(e.right, { kind: "f64" }, `bin ${e.op} right`);
        }
        const isCompare = ["<", "<=", ">", ">=", "===", "!=="].includes(e.op);
        if (!typeEquals(e.type, isCompare ? BOOL : { kind: "f64" })) {
          err(`bin ${e.op} result must be ${isCompare ? "bool" : "f64"}`, e.loc);
        }
        break;
      }
      case "unary":
        checkExpr(e.operand);
        if (e.op === "-" || e.op === "~") {
          expectType(e.operand, { kind: "f64" }, `unary ${e.op}`);
          if (e.type.kind !== "f64") err(`unary ${e.op} must be f64`, e.loc);
        } else {
          expectType(e.operand, BOOL, "unary !");
          if (e.type.kind !== "bool") err("unary ! must be bool", e.loc);
        }
        break;
      case "incDec": {
        // Expression-position ++/--: an f64 local or module global,
        // mutable, read-and-written in place.
        const binding = locals.get(e.localId) ?? globals.get(e.localId);
        if (!binding) err(`incDec of undeclared local/global "${e.localId}"`, e.loc);
        else {
          if (!binding.mutable && locals.has(e.localId)) {
            err(`incDec of immutable local "${binding.name}"`, e.loc);
          }
          if (binding.type.kind !== "f64") {
            err(`incDec of non-f64 binding "${binding.name}" (${binding.type.kind})`, e.loc);
          }
        }
        if (e.type.kind !== "f64") err("incDec must be f64", e.loc);
        break;
      }
      case "fieldIncDec": {
        // Expression-position ++/-- over a class field: an f64 field, or a
        // dyn field with fieldDyn set (validated numeric read-modify-write).
        checkExpr(e.obj);
        const cls = classes.get(e.className);
        const field = cls?.fields.find((f) => f.name === e.field);
        if (!cls) err(`fieldIncDec on undeclared class "${e.className}"`, e.loc);
        else if (!field) err(`class ${e.className} has no field "${e.field}"`, e.loc);
        else {
          expectType(e.obj, { kind: "object", className: e.className }, "fieldIncDec receiver");
          if (e.fieldDyn ? field.type.kind !== "dyn" : field.type.kind !== "f64") {
            err(`fieldIncDec ${e.className}.${e.field} field/flag mismatch (${field.type.kind})`, e.loc);
          }
        }
        if (e.type.kind !== "f64") err("fieldIncDec must be f64", e.loc);
        break;
      }
      case "assignExpr": {
        // Expression-position `x = e`: a mutable local or module global,
        // written with a value of its own type; the expression yields it.
        checkExpr(e.value);
        const binding = locals.get(e.localId) ?? globals.get(e.localId);
        if (!binding) err(`assignExpr to undeclared local/global "${e.localId}"`, e.loc);
        else {
          if (!binding.mutable && locals.has(e.localId)) {
            err(`assignExpr to immutable local "${binding.name}"`, e.loc);
          }
          if (!typeEquals(binding.type, e.type)) {
            err(`assignExpr type must match binding "${binding.name}" (${binding.type.kind} vs ${e.type.kind})`, e.loc);
          }
        }
        if (!typeEquals(e.value.type, e.type)) {
          err(`assignExpr value type must match its own type`, e.loc);
        }
        break;
      }
      case "seqExpr": {
        // Statements in an expression: straight-line writes only — no
        // control flow, no jumps (the C emission point is mid-expression).
        const allowed = new Set(["varDecl", "assign", "exprStmt", "fieldSet", "ordNote", "recordSet", "recordKeySet", "recordKeyDelete", "arraySet", "bytesSet", "block"]);
        // The one branch admitted: a GUARD, `if (c) {} else { throw-fence }`.
        // Its cold side leaves the region by unwinding, exactly like a throw
        // anywhere else in an expression.
        const isGuard = (s: IrStmt): boolean =>
          s.kind === "if" && s.then.length === 0 && s.else_ !== null && s.else_.length === 1 && s.else_[0]!.kind === "runtimeFence";
        const flat = (ss: IrStmt[]): void => {
          for (const s of ss) {
            if (isGuard(s)) {
              checkStmt(s);
              continue;
            }
            if (!allowed.has(s.kind)) {
              err(`seqExpr statement kind "${s.kind}" is not straight-line`, s.loc);
              continue;
            }
            if (s.kind === "block") {
              flat(s.body);
              continue;
            }
            checkStmt(s);
          }
        };
        flat(e.stmts);
        checkExpr(e.result);
        if (!typeEquals(e.result.type, e.type)) err(`seqExpr type must match its result`, e.loc);
        break;
      }
      case "dynDestrCheck": {
        checkExpr(e.value);
        if (e.value.type.kind !== "dyn" && e.value.type.kind !== "jsval") err("dynDestrCheck value must be dyn or jsval", e.loc);
        if (e.type.kind !== e.value.type.kind) err("dynDestrCheck must have its value's type", e.loc);
        break;
      }
      case "dynIterN": {
        checkExpr(e.value);
        if (e.value.type.kind !== "dyn" && e.value.type.kind !== "jsval") err("dynIterN value must be dyn or jsval", e.loc);
        if (e.type.kind !== e.value.type.kind) err("dynIterN must have its value's type", e.loc);
        if (!Number.isInteger(e.count) || e.count < 0) err("dynIterN count must be a non-negative integer", e.loc);
        break;
      }
      case "dynArrFrom": {
        checkExpr(e.value);
        if (e.value.type.kind !== "dyn") err("dynArrFrom value must be dyn", e.loc);
        if (e.type.kind !== "dyn") err("dynArrFrom must produce a dyn array", e.loc);
        break;
      }
      case "toBool":
        checkExpr(e.operand);
        if (
          e.operand.type.kind !== "f64" &&
          e.operand.type.kind !== "string" &&
          e.operand.type.kind !== "union" &&
          !REF_TRUTHY_KINDS.has(e.operand.type.kind)
        ) {
          err(`toBool operand must be f64|string|union|ref, got ${e.operand.type.kind}`, e.loc);
        }
        if (e.operand.type.kind === "union") checkTruthyUnion(e.operand.type.unionId, e.loc);
        if (e.type.kind !== "bool") err("toBool must be bool", e.loc);
        break;
      case "logical":
        checkExpr(e.left);
        checkExpr(e.right);
        if (
          e.type.kind !== "f64" && e.type.kind !== "string" && e.type.kind !== "bool" &&
          e.type.kind !== "jsval" && e.type.kind !== "union" && e.type.kind !== "dyn"
        ) {
          err(`logical ${e.op} must be f64|string|bool|jsval|union|dyn, got ${e.type.kind}`, e.loc);
        }
        if (e.type.kind === "union") checkTruthyUnion(e.type.unionId, e.loc);
        expectType(e.left, e.type, `logical ${e.op} left`);
        expectType(e.right, e.type, `logical ${e.op} right`);
        break;
      case "unionEq": {
        checkExpr(e.left);
        checkExpr(e.right);
        if (!unions.has(e.unionId)) err(`unionEq of unknown union ${e.unionId}`, e.loc);
        const ut: IrType = { kind: "union", unionId: e.unionId };
        expectType(e.left, ut, "unionEq left");
        expectType(e.right, ut, "unionEq right");
        if (e.type.kind !== "bool") err("unionEq must be bool", e.loc);
        break;
      }
      case "strConcat":
        checkExpr(e.left);
        checkExpr(e.right);
        expectType(e.left, STRING, "strConcat left");
        expectType(e.right, STRING, "strConcat right");
        if (e.type.kind !== "string") err("strConcat must be string", e.loc);
        break;
      case "strEq":
      case "strCmp":
        checkExpr(e.left);
        checkExpr(e.right);
        expectType(e.left, STRING, `${e.kind} left`);
        expectType(e.right, STRING, `${e.kind} right`);
        if (e.type.kind !== "bool") err(`${e.kind} must be bool`, e.loc);
        break;
      case "ternary":
        checkExpr(e.cond);
        checkExpr(e.then);
        checkExpr(e.else_);
        expectType(e.cond, BOOL, "ternary condition");
        expectType(e.then, e.type, "ternary then-branch");
        expectType(e.else_, e.type, "ternary else-branch");
        if (e.type.kind === "void") err("ternary must not be void", e.loc);
        break;
      case "optChain": {
        checkExpr(e.receiver);
        // An island-handle chain (`x?.y` on 'any'): the nullish test is a
        // runtime ask of the engine value; the body is the plain island
        // operation over the bound handle, and both body and result stay
        // jsval (the unit path is the engine's undefined).
        if (e.receiver.type.kind === "jsval") {
          if (activeChains.has(e.id)) err(`optChain id "${e.id}" shadows an active chain`, e.loc);
          activeChains.set(e.id, JSVAL);
          checkExpr(e.body);
          activeChains.delete(e.id);
          if (e.body.type.kind !== "jsval") {
            err(`jsval optChain with ${e.body.type.kind} body`, e.loc);
          }
          if (e.type.kind !== "jsval") {
            err(`jsval optChain must be jsval, got ${e.type.kind}`, e.loc);
          }
          break;
        }
        // A dyn (dyn) chain (`rawName?.match(re)` on a JSON.parse result):
        // the nullish test reads the node's kind tag; the body is the
        // validated dynamic dispatch, its result converted back into the
        // dyn (dynFrom) — so body and result are dyn, or void for
        // statement-position chains.
        if (e.receiver.type.kind === "dyn") {
          if (activeChains.has(e.id)) err(`optChain id "${e.id}" shadows an active chain`, e.loc);
          activeChains.set(e.id, DYN);
          checkExpr(e.body);
          activeChains.delete(e.id);
          if (e.body.type.kind !== "dyn" && e.body.type.kind !== "void") {
            err(`dyn optChain with ${e.body.type.kind} body`, e.loc);
          }
          if (e.type.kind !== "dyn" && e.type.kind !== "void") {
            err(`dyn optChain must be dyn or void, got ${e.type.kind}`, e.loc);
          }
          if (e.type.kind === "void" && e.body.type.kind !== "void") {
            err(`void dyn optChain with ${e.body.type.kind} body`, e.loc);
          }
          break;
        }
        if (e.receiver.type.kind !== "union") {
          err(`optChain receiver must be a union, got ${e.receiver.type.kind}`, e.loc);
          break;
        }
        const def = unions.get(e.receiver.type.unionId);
        if (!def) {
          err(`optChain receiver references unknown union ${e.receiver.type.unionId}`, e.loc);
          break;
        }
        const rest = def.arms.filter((a) => !isUnitType(a));
        if (rest.length === 0 || rest.length === def.arms.length) {
          err("optChain receiver must have unit arms and at least one non-unit arm", e.loc);
          break;
        }
        // ONE non-unit arm: the bind is that arm's peeked payload. MORE
        // than one: nothing survives the guard but a SUB-UNION, so the
        // bind is the RECEIVER BOX itself, tag intact, and the body owns
        // the narrowing (lowerOptionalChain's subUnionRecv). The arms
        // decide which, on all three of the frontend, the C emitter and
        // the LLVM emitter, so the three cannot disagree — and the
        // multi-arm form is admitted only over RECORD arms, the shape the
        // body's per-arm field read serves.
        // (or MAP arms, or SET arms: the body dispatches the member on the
        // tag — lowerUnionContainerDispatch.)
        if (
          rest.length > 1 &&
          !rest.every((a) => a.kind === "record") &&
          !rest.every((a) => a.kind === "map") &&
          !rest.every((a) => a.kind === "set")
        ) {
          err("multi-arm optChain receiver must have record, map or set non-unit arms", e.loc);
          break;
        }
        if (activeChains.has(e.id)) err(`optChain id "${e.id}" shadows an active chain`, e.loc);
        activeChains.set(e.id, rest.length === 1 ? rest[0]! : e.receiver.type);
        checkExpr(e.body);
        activeChains.delete(e.id);
        if (e.type.kind === "void") {
          if (e.body.type.kind !== "void") {
            err(`void optChain with ${e.body.type.kind} body`, e.loc);
          }
          break;
        }
        expectType(e.body, e.type, "optChain body");
        // dyn results carry the unit path as the undefined dyn value; every
        // other value result needs an undefined arm to land on.
        if (e.type.kind !== "dyn") {
          const rdef = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          if (!rdef || !rdef.arms.some((a) => a.kind === "undefinedT")) {
            err("optChain type must be void, dyn, or an undefined-armed union", e.loc);
          }
        }
        break;
      }
      case "chainRecv": {
        const bound = activeChains.get(e.id);
        if (!bound) {
          err(`chainRecv "${e.id}" outside its optChain body`, e.loc);
          break;
        }
        expectType(e, bound, "chainRecv");
        break;
      }
      case "nullish": {
        checkExpr(e.left);
        checkExpr(e.right);
        expectType(e.right, e.type, "nullish right operand");
        // The ISLAND form: `a ?? b` over an engine value — left, right,
        // and result are all handles (the emitters' jsval nullish arm).
        if (e.left.type.kind === "jsval") {
          if (e.type.kind !== "jsval") err("jsval nullish must answer jsval", e.loc);
          break;
        }
        // The CHECKED-DYNAMIC form: the runtime kind decides (the
        // emitters' scr_dyn_is_nullish arm) — left, right, and result
        // all live in the checked-dynamic tree.
        if (e.left.type.kind === "dyn") {
          if (e.type.kind !== "dyn") err("dyn nullish must answer dyn", e.loc);
          break;
        }
        if (e.left.type.kind !== "union") {
          err(`nullish left must be a union, got ${e.left.type.kind}`, e.loc);
          break;
        }
        const def = unions.get(e.left.type.unionId);
        if (!def) {
          err(`nullish left references unknown union ${e.left.type.unionId}`, e.loc);
          break;
        }
        if (!def.arms.some(isUnitType)) {
          err("nullish left union has no unit arm (frontend must fence)", e.loc);
        }
        // Three shapes: pass-through (type === left's union), narrowed
        // (type === the union's SINGLE non-unit arm) and RETAGGED — the
        // default widened the result, so the non-nullish path re-wraps the
        // left's payload arm-wise. The retagged shape is admissible exactly
        // when every non-unit arm of the left has an IDENTICAL arm in the
        // result union: that map is what both emitters derive, and a left
        // arm with no home would have no tag to wrap into.
        if (!typeEquals(e.type, e.left.type)) {
          const rest = def.arms.filter((a) => !isUnitType(a));
          const narrowed = rest.length === 1 && typeEquals(e.type, rest[0]!);
          const resDef = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const retagged =
            resDef !== undefined && rest.every((a) => resDef.arms.some((b) => typeEquals(a, b)));
          if (!narrowed && !retagged) {
            err(
              "nullish type must be the left union, its single non-unit arm, or a union carrying every non-unit arm",
              e.loc,
            );
          }
        }
        break;
      }
      case "orDefault": {
        checkExpr(e.left);
        checkExpr(e.right);
        expectType(e.right, e.type, "orDefault right operand");
        if (e.left.type.kind !== "union") {
          err(`orDefault left must be a union, got ${e.left.type.kind}`, e.loc);
          break;
        }
        const def = unions.get(e.left.type.unionId);
        if (!def) {
          err(`orDefault left references unknown union ${e.left.type.unionId}`, e.loc);
          break;
        }
        // The `&&` mirror only exists in the retagged shape: the falsy
        // side of `&&` cannot be a single non-unit arm extraction (a unit
        // arm is falsy, and extracting one is not a value).
        if (e.negated && e.retag === undefined) {
          err("negated orDefault (the `&&` mirror) requires a retag helper", e.loc);
          break;
        }
        // Retagged shape: the surviving side is a call to the named helper,
        // so the arm count is free and the type rule is the helper's signature.
        if (e.retag !== undefined) {
          const helper = functions.get(e.retag);
          if (!helper) {
            err(`orDefault retag calls undeclared function "${e.retag}"`, e.loc);
          } else if (helper.params.length !== 1 || !typeEquals(helper.params[0]!.type, e.left.type)) {
            err(`orDefault retag ${e.retag} must take exactly the left union`, e.loc);
          } else if (!typeEquals(callSiteReturnType(helper), e.type)) {
            err(`orDefault retag ${e.retag} must return the node's type`, e.loc);
          }
          break;
        }
        const rest = def.arms.filter((a) => !isUnitType(a));
        if (rest.length !== 1 || !typeEquals(e.type, rest[0]!)) {
          err("orDefault type must be the left union's single non-unit arm", e.loc);
        }
        break;
      }
      case "toString":
        checkExpr(e.operand);
        if (e.operand.type.kind === "union") {
          // Union operands dispatch through the per-union ToString helper;
          // every arm needs a text (unit/string/f64/bool, plus the Buffer
          // arm whose toString IS the utf8 decode — the frontend fences
          // unions with other ref arms, where JS prints "[object Object]").
          const def = unions.get(e.operand.type.unionId);
          if (!def) {
            err(`toString of unknown union ${e.operand.type.unionId}`, e.loc);
          } else if (
            !def.arms.every(
              (a) =>
                a.kind === "undefinedT" || a.kind === "nullT" ||
                a.kind === "string" || a.kind === "f64" || a.kind === "bool" ||
                (a.kind === "bytes" && a.elem === "u8") ||
                // Map/Set arms: Object.prototype.toString's constant too.
                a.kind === "map" || a.kind === "set" ||
                // A plain data RECORD arm: Object.prototype.toString's
                // constant, decidable here for the same reason the LONE
                // record operand is — not a tuple (which prints its
                // elements) and no `toString` FIELD (which JS would call).
                (a.kind === "record" && (() => {
                  const s = records.get(a.shapeId);
                  return s !== undefined && !s.tuple && !s.fields.some((f) => f.name === "toString");
                })()),
            )
          ) {
            err("toString union operand has a non-stringable arm (frontend must fence)", e.loc);
          }
        } else if (
          e.operand.type.kind !== "f64" &&
          e.operand.type.kind !== "bool" &&
          e.operand.type.kind !== "caught" &&
          e.operand.type.kind !== "dyn" &&
          // Plain data records print Object.prototype.toString's constant
          // (tuples and toString-field shapes are fenced in the frontend).
          e.operand.type.kind !== "record"
        ) {
          err(`toString operand must be f64|bool|caught|dyn|record, got ${e.operand.type.kind}`, e.loc);
        }
        if (e.type.kind !== "string") err("toString must be string", e.loc);
        break;
      case "strIntrinsic": {
        checkExpr(e.receiver);
        expectType(e.receiver, STRING, `strIntrinsic ${e.method} receiver`);
        const sig = STR_INTRINSIC_SIGS[e.method];
        if (e.args.length < sig.minArgs || e.args.length > sig.argTypes.length) {
          const want =
            sig.minArgs === sig.argTypes.length
              ? `${sig.argTypes.length}`
              : `${sig.minArgs}-${sig.argTypes.length}`;
          err(`strIntrinsic ${e.method}: ${e.args.length} args, expected ${want}`, e.loc);
        }
        e.args.forEach((a, i) => {
          checkExpr(a);
          const want = sig.argTypes[i];
          if (want) expectType(a, want, `strIntrinsic ${e.method} arg ${i}`);
        });
        if (!typeEquals(e.type, sig.result)) {
          err(`strIntrinsic ${e.method} must be ${sig.result.kind}, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "regexLit": {
        if (e.type.kind !== "regex") err("regexLit must be regex-typed", e.loc);
        if (!/^[gimsuvy]*$/.test(e.flags)) {
          err(`regexLit flags "${e.flags}" outside the supported alphabet (gimsuvy)`, e.loc);
        }
        if (new Set(e.flags).size !== e.flags.length) {
          err(`regexLit flags "${e.flags}" contain a duplicate`, e.loc);
        }
        break;
      }
      case "templateStrings": {
        if (e.type.kind !== "array" || e.type.elem.kind !== "string") {
          err("templateStrings must be string[]-typed", e.loc);
        }
        if (e.key === "") err("templateStrings key must be non-empty", e.loc);
        break;
      }
      case "regexIntrinsic": {
        checkExpr(e.receiver);
        const sig = REGEX_INTRINSIC_SIGS[e.method];
        expectType(e.receiver, sig.receiver, `regexIntrinsic ${e.method} receiver`);
        if (e.args.length !== sig.argTypes.length) {
          err(`regexIntrinsic ${e.method}: ${e.args.length} args, expected ${sig.argTypes.length}`, e.loc);
        }
        e.args.forEach((a, i) => {
          checkExpr(a);
          const want = sig.argTypes[i];
          if (want) expectType(a, want, `regexIntrinsic ${e.method} arg ${i}`);
        });
        if (e.method === "match" || e.method === "exec") {
          // The `string[] | null` union (program-dependent id) — checked
          // by arms, like the libCall case checks process.envGet.
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms.some((a) => a.kind === "array" && a.elem.kind === "string") &&
            def.arms.some((a) => a.kind === "nullT");
          if (!ok) err("regexIntrinsic match must be the string[] | null union", e.loc);
          break;
        }
        if (!typeEquals(e.type, sig.result)) {
          err(`regexIntrinsic ${e.method} must be ${sig.result.kind}, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "arrayLit": {
        if (e.type.kind !== "array") {
          err(`arrayLit must be array-typed, got ${e.type.kind}`, e.loc);
          break;
        }
        const elem = e.type.elem;
        const spreadSet = new Set(e.spreads ?? []);
        for (const i of spreadSet) {
          if (!Number.isInteger(i) || i < 0 || i >= e.elems.length) {
            err(`arrayLit spread index ${i} out of range`, e.loc);
          }
        }
        e.elems.forEach((el, i) => {
          checkExpr(el);
          // Spread positions hold a same-typed ARRAY (copied element-wise);
          // plain positions hold one element.
          expectType(el, spreadSet.has(i) ? e.type : elem, `arrayLit element ${i}`);
        });
        break;
      }
      case "arrayNewLen": {
        // Mapper-less Array.from({length: n}). Refcounted elements carry a
        // readable absent value (the interned undefined arm, or NULL for a
        // slot that must be written first). SCALARS carry only their zero,
        // which would read 0/false where Node reads undefined — so the
        // frontend builds this node for them ONLY where it has proven every
        // slot is written before any read (the whole-range fill and the
        // counting-loop fill), and the zero is never observed. The element
        // kinds outside both stories stay out.
        if (e.type.kind !== "array") {
          err(`arrayNewLen must be array-typed, got ${e.type.kind}`, e.loc);
          break;
        }
        const nlElem = e.type.elem;
        if (!isRefCounted(nlElem) && nlElem.kind !== "f64" && nlElem.kind !== "bool") {
          err(`arrayNewLen with ${nlElem.kind} elements (no absent value)`, e.loc);
        }
        checkExpr(e.length);
        expectType(e.length, F64, "arrayNewLen length");
        break;
      }
      case "arrayGet": {
        checkExpr(e.arr);
        checkExpr(e.index);
        expectType(e.index, F64, "arrayGet index");
        if (e.arr.type.kind !== "array") {
          err(`arrayGet on non-array ${e.arr.type.kind}`, e.loc);
        } else if (!typeEquals(e.type, e.arr.type.elem)) {
          err(`arrayGet result ${e.type.kind} != element ${e.arr.type.elem.kind}`, e.loc);
        } else if (e.holeOnMiss && e.arr.type.elem.kind !== "f64") {
          err(`arrayGet holeOnMiss over ${e.arr.type.elem.kind} elements`, e.loc);
        } else if (e.nanOnMiss && e.arr.type.elem.kind !== "f64") {
          err(`arrayGet nanOnMiss over ${e.arr.type.elem.kind} elements`, e.loc);
        } else if (e.tryRef && (e.arr.type.elem.kind === "f64" || e.arr.type.elem.kind === "bool")) {
          err(`arrayGet tryRef over ${e.arr.type.elem.kind} elements`, e.loc);
        }
        break;
      }
      case "bytesNew": {
        if (e.type.kind !== "bytes") {
          err(`bytesNew of non-bytes type ${e.type.kind}`, e.loc);
          break;
        }
        if (e.source) {
          checkExpr(e.source);
          const sk = e.source.type;
          if (sk.kind === "bytes") {
            // Same-elem copies only (cross-kind construction is fenced).
            if (!typeEquals(sk, e.type)) {
              err(`bytesNew copy source elem mismatch`, e.loc);
            }
          } else if (sk.kind === "array") {
            // A bigint view's source holds bigints; every other view's, doubles.
            const wantSrc = e.type.kind === "bytes" && (e.type.elem === "i64" || e.type.elem === "u64") ? "bigint" : "f64";
            if (sk.elem.kind !== wantSrc) {
              err(`bytesNew array source must hold ${wantSrc}, got ${sk.elem.kind}`, e.loc);
            }
          } else if (sk.kind !== "f64" && sk.kind !== "dyn") {
            // dyn: the runtime tag dispatch (scr_bytes_from_dyn) — the
            // constructor's own overload set, decided at run time.
            err(`bytesNew source of kind ${sk.kind}`, e.loc);
          }
        }
        break;
      }
      case "bytesIntrinsic": {
        checkExpr(e.receiver);
        if (e.receiver.type.kind !== "bytes") {
          err(`bytesIntrinsic ${e.method} on non-bytes ${e.receiver.type.kind}`, e.loc);
          break;
        }
        const recv = e.receiver.type;
        // The dvGet* getters read through a DataView — always a bytes<u8>
        // view; dataViewNew and byteOffset take ANY elem kind (views form
        // over any typed array's storage, owners answer byteOffset 0).
        const isDvGet = e.method.startsWith("dvGet");
        const isNum =
          e.method === "readNum" || e.method === "writeNum" || e.method === "readNumVar" || e.method === "writeNumVar";
        const U8_ONLY_EXTRA: ReadonlySet<string> = new Set([
          "toString", "equals", "compareBuf", "indexOf", "lastIndexOf", "includes",
          "indexOfNum", "lastIndexOfNum", "includesNum", "fill", "fillNum", "fillStr",
          "copy", "swap16", "swap32", "swap64", "writeStr", "writeStrDyn",
        ]);
        const u8Only = U8_ONLY_EXTRA.has(e.method) || isNum || isDvGet;
        if (u8Only && recv.elem !== "u8") {
          err(`bytesIntrinsic ${e.method} on a ${recv.elem} receiver (u8 only)`, e.loc);
        }
        // The numeric families' kind rides as args[0] — ALWAYS a string
        // literal (the backend maps it to the runtime tag at compile
        // time; a runtime-valued kind has no meaning).
        if (isNum && e.args[0]?.kind !== "strLit") {
          err(`bytesIntrinsic ${e.method} args[0] must be a strLit kind token`, e.loc);
        }
        // fillStr/writeStr carry their NORMALIZED encoding as args[1],
        // always a strLit (the frontend folds the aliases).
        if ((e.method === "fillStr" || e.method === "writeStr") && e.args[1]?.kind !== "strLit") {
          err(`bytesIntrinsic ${e.method} args[1] must be a strLit encoding`, e.loc);
        }
        const EXTRA_SIGS: Record<string, { argTypes: IrType[]; minArgs: number; result: IrType } | undefined> = {
          equals: { argTypes: [BYTES_U8], minArgs: 1, result: BOOL },
          compareBuf: { argTypes: [BYTES_U8, F64, F64, F64, F64], minArgs: 1, result: F64 },
          // [needle, align, byteOffset?] — an OMITTED byteOffset is Node's
          // search-everything default (the backend passes NaN).
          indexOf: { argTypes: [BYTES_U8, F64, F64], minArgs: 2, result: F64 },
          lastIndexOf: { argTypes: [BYTES_U8, F64, F64], minArgs: 2, result: F64 },
          includes: { argTypes: [BYTES_U8, F64, F64], minArgs: 2, result: BOOL },
          indexOfNum: { argTypes: [F64, F64], minArgs: 1, result: F64 },
          lastIndexOfNum: { argTypes: [F64, F64], minArgs: 1, result: F64 },
          includesNum: { argTypes: [F64, F64], minArgs: 1, result: BOOL },
          fill: { argTypes: [BYTES_U8, F64, F64], minArgs: 1, result: BYTES_U8 },
          fillNum: { argTypes: [F64, F64, F64], minArgs: 1, result: BYTES_U8 },
          // Per-element TypedArray fill (any elem — the non-u8 fill path).
          fillElem: { argTypes: [F64, F64, F64], minArgs: 1, result: bytesOf(recv.elem) },
          // copyWithin(target[, start[, end]]) -> the receiver, same elem.
          copyWithin: { argTypes: [F64, F64, F64], minArgs: 1, result: bytesOf(recv.elem) },
          fillStr: { argTypes: [STRING, STRING, F64, F64], minArgs: 2, result: BYTES_U8 },
          copy: { argTypes: [BYTES_U8, F64, F64, F64], minArgs: 1, result: F64 },
          swap16: { argTypes: [], minArgs: 0, result: BYTES_U8 },
          swap32: { argTypes: [], minArgs: 0, result: BYTES_U8 },
          swap64: { argTypes: [], minArgs: 0, result: BYTES_U8 },
          writeStr: { argTypes: [STRING, STRING, F64, F64], minArgs: 3, result: F64 },
          writeStrDyn: { argTypes: [STRING, STRING, F64, F64], minArgs: 3, result: F64 },
        };
        // Object.hasOwn: "toString" is a real method name here and must
        // not answer from Object.prototype.
        const extraSig = Object.hasOwn(EXTRA_SIGS, e.method) ? EXTRA_SIGS[e.method] : undefined;
        const sig: { argTypes: IrType[]; minArgs: number; result: IrType } = extraSig ?? (
          e.method === "length" || e.method === "byteLength" || e.method === "byteOffset"
            ? { argTypes: [], minArgs: 0, result: F64 }
            : e.method === "arrayBuffer"
              ? { argTypes: [], minArgs: 0, result: bytesOf("buf") }
            : e.method === "f64Ok"
              ? { argTypes: [F64], minArgs: 1, result: BOOL }
            : e.method === "get"
              ? { argTypes: [F64], minArgs: 1, result: bytesValueType(recv.elem) }
              : e.method === "fillBig"
                ? { argTypes: [BIGINT_T, F64, F64], minArgs: 1, result: bytesOf(recv.elem) }
              : e.method === "indexOfBig"
                ? { argTypes: [BIGINT_T, F64], minArgs: 1, result: F64 }
              : e.method === "includesBig"
                ? { argTypes: [BIGINT_T, F64], minArgs: 1, result: BOOL }
              : e.method === "toArrayBig"
                ? { argTypes: [], minArgs: 0, result: arrayOf(BIGINT_T) }
              : e.method === "lastIndexOfBig"
                ? { argTypes: [BIGINT_T, F64], minArgs: 1, result: F64 }
              : e.method === "sortBig"
                ? { argTypes: [], minArgs: 0, result: bytesOf(recv.elem) }
              : e.method === "slice" || e.method === "subarray"
                ? { argTypes: [F64, F64], minArgs: 0, result: bytesOf(recv.elem) }
                : e.method === "toReversed"
                  ? { argTypes: [], minArgs: 0, result: bytesOf(recv.elem) }
                : e.method === "with"
                  ? { argTypes: [F64, F64], minArgs: 2, result: bytesOf(recv.elem) }
                  : e.method === "join"
                    ? { argTypes: [STRING], minArgs: 1, result: STRING }
                    : e.method === "toArray"
                      ? { argTypes: [], minArgs: 0, result: arrayOf(F64) }
                : e.method === "setFrom"
                  ? { argTypes: [bytesOf(recv.elem), F64], minArgs: 1, result: VOID }
                  : e.method === "toString"
                    ? { argTypes: [STRING, F64, F64], minArgs: 1, result: STRING }
                    : e.method === "readNum"
                      ? { argTypes: [STRING, F64], minArgs: 2, result: F64 }
                      : e.method === "writeNum"
                        ? { argTypes: [STRING, F64, F64], minArgs: 3, result: F64 }
                        : e.method === "readNumVar"
                          ? { argTypes: [STRING, F64, F64], minArgs: 3, result: F64 }
                          : e.method === "writeNumVar"
                            ? { argTypes: [STRING, F64, F64, F64], minArgs: 4, result: F64 }
                            : e.method === "dataViewNew"
                              ? { argTypes: [F64, F64], minArgs: 0, result: BYTES_U8 }
                              : e.method.startsWith("dvSet")
                                ? {
                                    // dvSet*: [offset, value], the 8-bit setters take no littleEndian.
                                    // The BIG pair's value is a BIGINT — the one
                                    // bytesIntrinsic argument that is not a scalar.
                                    argTypes:
                                      e.method === "dvSetUint8" || e.method === "dvSetInt8"
                                        ? [F64, F64]
                                        : DV_BIG_SET_METHODS.has(e.method)
                                          ? [F64, BIGINT_T, BOOL]
                                          : [F64, F64, BOOL],
                                    minArgs: 2,
                                    result: VOID,
                                  }
                                : {
                                    // dvGet*: the 8-bit getters take no littleEndian.
                                    argTypes:
                                      e.method === "dvGetUint8" || e.method === "dvGetInt8" ? [F64] : [F64, BOOL],
                                    minArgs: 1,
                                    result: F64,
                                  });
        if (e.args.length < sig.minArgs || e.args.length > sig.argTypes.length) {
          err(`bytesIntrinsic ${e.method}: ${e.args.length} args`, e.loc);
        }
        e.args.forEach((a, i) => {
          checkExpr(a);
          const want = sig.argTypes[i];
          if (want) expectType(a, want, `bytesIntrinsic ${e.method} arg ${i}`);
        });
        if (!typeEquals(e.type, sig.result)) {
          err(`bytesIntrinsic ${e.method} result must be ${sig.result.kind}, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "arrIntrinsic": {
        checkExpr(e.receiver);
        if (e.receiver.type.kind !== "array") {
          err(`arrIntrinsic ${e.method} on non-array ${e.receiver.type.kind}`, e.loc);
          break;
        }
        const elem = e.receiver.type.elem;
        const sig =
          e.method === "push" || e.method === "unshift"
            ? { argTypes: e.args.map(() => elem), result: F64 }
            : e.method === "reverse"
            ? { argTypes: [], result: e.receiver.type }
            : e.method === "copyWithin"
              ? { argTypes: [F64, F64, F64], result: e.receiver.type }
            : e.method === "fill"
              ? { argTypes: [elem, F64, F64], result: e.receiver.type }
            : e.method === "setLength"
              ? { argTypes: [F64], result: VOID }
            : e.method === "hasIndex" || e.method === "hasSlot"
              ? { argTypes: [F64], result: BOOL }
            : e.method === "hasHoles"
              ? { argTypes: [], result: BOOL }
            : e.method === "compactHoles"
              ? { argTypes: [], result: F64 }
            : e.method === "clearIndex"
              ? { argTypes: [F64], result: VOID }
            : e.method === "pushSpread" || e.method === "pushAll"
              ? { argTypes: [e.receiver.type], result: F64 }
              : e.method === "pop"
              ? { argTypes: [], result: elem }
              : e.method === "indexOf"
                ? { argTypes: [elem], result: F64 }
                : e.method === "includes"
                  ? { argTypes: [elem], result: BOOL }
                  : e.method === "join"
                    ? { argTypes: [STRING], result: STRING }
                : e.method === "slice"
                  ? { argTypes: [F64, F64], result: e.receiver.type }
                  : e.method === "toReversed"
                    ? { argTypes: [], result: e.receiver.type }
                    : e.method === "toSpliced"
                      ? { argTypes: [F64, F64, e.receiver.type], result: e.receiver.type }
                      : e.method === "with"
                        ? { argTypes: [F64, elem], result: e.receiver.type }
                  : e.method === "splice"
                    ? (e.args.length === 3
                      ? { argTypes: [F64, F64, e.receiver.type], result: e.receiver.type }
                      : { argTypes: [F64, F64], result: e.receiver.type })
                        : e.method === "shift"
                          ? { argTypes: [], result: e.type } // union-checked below
                          : { argTypes: [], result: F64 }; // length
        if (
          e.method === "join" &&
          elem.kind !== "f64" && elem.kind !== "string" && elem.kind !== "bool" && elem.kind !== "dyn" &&
          !(
            elem.kind === "union" &&
            (unions
              .get(elem.unionId)
              ?.arms.every(
                (a) => a.kind === "f64" || a.kind === "string" || a.kind === "bool" || isUnitType(a),
              ) ??
              false)
          )
        ) {
          err(`arrIntrinsic join on ${elem.kind} elements (frontend must reject)`, e.loc);
        }
        if ((e.method === "indexOf" || e.method === "includes") && elem.kind === "union") {
          // Union boxes are compiler artifacts — pointer identity would
          // misjudge JS ===; the frontend fences these.
          err(`arrIntrinsic ${e.method} on union elements (frontend must reject)`, e.loc);
        }
        if (e.method === "shift" && elem.kind === "dyn") {
          // A dyn element: the result is a dyn box (undefined included).
          if (e.type.kind !== "dyn") err("arrIntrinsic shift on dyn elements must yield dyn", e.loc);
        } else if (e.method === "shift") {
          // The result is the interned `elem | undefined` union (union
          // elements are frontend-fenced, so the arms never collide).
          if (elem.kind === "union") {
            err("arrIntrinsic shift on union elements (frontend must reject)", e.loc);
          }
          const rdef = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          if (
            !rdef ||
            !rdef.arms.some((a) => a.kind === "undefinedT") ||
            !rdef.arms.some((a) => typeEquals(a, elem))
          ) {
            err("arrIntrinsic shift result must be the elem|undefined union", e.loc);
          }
        }
        // slice's indices, splice's count, and fill's range are optional
        // (omitted args omitted from the IR — backends fill the defaults);
        // everything else is exact.
        const minArgs =
          e.method === "slice" ? 0 : e.method === "splice" || e.method === "fill" ? 1 : sig.argTypes.length;
        if (e.args.length < minArgs || e.args.length > sig.argTypes.length) {
          err(`arrIntrinsic ${e.method}: ${e.args.length} args, expected ${sig.argTypes.length}`, e.loc);
        }
        e.args.forEach((a, i) => {
          checkExpr(a);
          const want = sig.argTypes[i];
          if (want) expectType(a, want, `arrIntrinsic ${e.method} arg ${i}`);
        });
        if (!typeEquals(e.type, sig.result)) {
          err(`arrIntrinsic ${e.method} must be ${sig.result.kind}, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "mapNew": {
        // A WeakMap construction rides this node. Its own fences differ:
        // the key must be a kind whose death the runtime observes
        // (isSupportedWeakKey, narrower than isSupportedMapKey), the value
        // must be refcounted (a scalar has no pointer to hold), and there
        // is never a seed — WeakMap takes no iterable in anything this
        // compiles.
        if (e.type.kind === "weakmap") {
          if (!isSupportedWeakKey(e.type.key)) {
            err(`weak mapNew key kind ${e.type.key.kind} (frontend must fence)`, e.loc);
          }
          if (!isSupportedWeakValue(e.type.value)) {
            err(`weak mapNew value kind ${e.type.value.kind} (frontend must fence)`, e.loc);
          }
          if ((e.seed?.length ?? 0) !== 0) {
            err("weak mapNew carries a seed", e.loc);
          }
          break;
        }
        if (e.type.kind !== "map") {
          err(`mapNew must be map-typed, got ${e.type.kind}`, e.loc);
          break;
        }
        if (!isSupportedMapKey(e.type.key)) {
          err(`mapNew key kind ${e.type.key.kind} (frontend must fence)`, e.loc);
        }
        if (!isSupportedMapValue(e.type.value)) {
          err(`mapNew value kind ${e.type.value.kind} (frontend must fence)`, e.loc);
        }
        // Seed entries lower pairwise, K/V-typed exactly like set() args.
        for (const pair of e.seed ?? []) {
          checkExpr(pair.key);
          expectType(pair.key, e.type.key, "mapNew seed key");
          checkExpr(pair.value);
          expectType(pair.value, e.type.value, "mapNew seed value");
        }
        break;
      }
      case "mapIntrinsic": {
        checkExpr(e.receiver);
        if (e.receiver.type.kind === "weakmap") {
          // get/set/has/delete only — the rest cannot be answered honestly
          // by a table whose entries vanish with their keys.
          if (e.method !== "get" && e.method !== "set" && e.method !== "has" && e.method !== "delete") {
            err(`WeakMap.${e.method} has no weak lowering (frontend must fence)`, e.loc);
            break;
          }
          const wk = e.receiver.type.key;
          const wv = e.receiver.type.value;
          const wantArgs = e.method === "set" ? 2 : 1;
          if (e.args.length !== wantArgs) {
            err(`WeakMap.${e.method}: ${e.args.length} args, expected ${wantArgs}`, e.loc);
            break;
          }
          for (const a of e.args) checkExpr(a);
          // TYPE-equal is all this can check, and it is NOT the property the
          // weak key needs. A width coercion answers a call whose result
          // type IS the key type -- that is what makes it a coercion -- so a
          // key that has been copied to reshape it passes here exactly like
          // one that was not. The property that matters is that the address
          // reaching the table is the CALLER'S, and it is only observable at
          // the source site: weakKeyArgIsIdentity, in lower-containers.ts.
          expectType(e.args[0]!, wk, `WeakMap.${e.method} key`);
          if (e.method === "set") expectType(e.args[1]!, wv, "WeakMap.set value");
          break;
        }
        if (e.receiver.type.kind !== "map") {
          err(`mapIntrinsic ${e.method} on non-map ${e.receiver.type.kind}`, e.loc);
          break;
        }
        const { key, value } = e.receiver.type;
        if (e.method === "get") {
          // Result is the interned `V | undefined` union: an undefined arm
          // must exist, and every OTHER arm must be V (V non-union) or one
          // of V's arms IN ORDER (V union — `undefined` sorts last in
          // canonical arm order, so tags coincide and the backend can hand
          // the stored box straight through).
          if (e.args.length !== 1) {
            err(`mapIntrinsic get: ${e.args.length} args, expected 1`, e.loc);
            break;
          }
          checkExpr(e.args[0]!);
          expectType(e.args[0]!, key, "mapIntrinsic get key");
          // A DYN-valued map answers a bare dyn: `unknown | undefined` is
          // `unknown`, and the checked-dynamic tree carries `undefined` as
          // a value, so the miss needs no arm and there is no union to
          // check the arms of.
          if (value.kind === "dyn") {
            if (e.type.kind !== "dyn") {
              err(`mapIntrinsic get over a dyn-valued map must return dyn`, e.loc);
            }
            break;
          }
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const rest = def ? def.arms.filter((a) => a.kind !== "undefinedT") : [];
          // When V is itself a union its own undefined arm (if any) folds
          // into the result's — compare the non-undefined arms pairwise.
          const varms =
            value.kind === "union"
              ? (unions.get(value.unionId)?.arms ?? []).filter((a) => a.kind !== "undefinedT")
              : [value];
          const ok =
            def &&
            rest.length === def.arms.length - 1 &&
            def.arms[def.arms.length - 1]!.kind === "undefinedT" &&
            rest.length === varms.length &&
            rest.every((a, i) => typeEquals(a, varms[i]!));
          if (!ok) {
            err(`mapIntrinsic get must return the 'V | undefined' union`, e.loc);
          }
          break;
        }
        const sig =
          e.method === "set"
            ? { argTypes: [key, value], result: VOID }
            : e.method === "has" || e.method === "delete"
              ? { argTypes: [key], result: BOOL }
              : e.method === "clear" || e.method === "iterEnter" || e.method === "iterExit"
                ? { argTypes: [], result: VOID }
                : e.method === "iterLive"
                  ? { argTypes: [F64], result: BOOL }
                  : e.method === "iterKey"
                    ? { argTypes: [F64], result: key }
                    : e.method === "iterValue"
                      ? { argTypes: [F64], result: value }
                      : { argTypes: [], result: F64 }; // size / iterCount
        if (e.args.length !== sig.argTypes.length) {
          err(`mapIntrinsic ${e.method}: ${e.args.length} args, expected ${sig.argTypes.length}`, e.loc);
        }
        e.args.forEach((a, i) => {
          checkExpr(a);
          const want = sig.argTypes[i];
          if (want) expectType(a, want, `mapIntrinsic ${e.method} arg ${i}`);
        });
        if (!typeEquals(e.type, sig.result)) {
          err(`mapIntrinsic ${e.method} must be ${sig.result.kind}, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "setNew": {
        if (e.type.kind !== "set") {
          err(`setNew must be set-typed, got ${e.type.kind}`, e.loc);
          break;
        }
        if (!isSupportedSetElem(e.type.elem)) {
          err(`setNew element kind ${e.type.elem.kind} (frontend must fence)`, e.loc);
        }
        // The seed is one T[]-typed expression (T = the element type).
        if (e.seed) {
          checkExpr(e.seed);
          expectType(e.seed, arrayOf(e.type.elem), "setNew seed");
        }
        break;
      }
      case "setIntrinsic": {
        checkExpr(e.receiver);
        if (e.receiver.type.kind !== "set") {
          err(`setIntrinsic ${e.method} on non-set ${e.receiver.type.kind}`, e.loc);
          break;
        }
        const { elem } = e.receiver.type;
        const sig =
          e.method === "add"
            ? { argTypes: [elem], result: VOID }
            : e.method === "has" || e.method === "delete"
              ? { argTypes: [elem], result: BOOL }
              : e.method === "clear" || e.method === "iterEnter" || e.method === "iterExit"
                ? { argTypes: [], result: VOID }
                : e.method === "iterLive"
                  ? { argTypes: [F64], result: BOOL }
                  : e.method === "iterKey"
                    ? { argTypes: [F64], result: elem }
                    : e.method === "toArray"
                      ? { argTypes: [], result: arrayOf(elem) }
                      : { argTypes: [], result: F64 }; // size / iterCount
        if (e.args.length !== sig.argTypes.length) {
          err(`setIntrinsic ${e.method}: ${e.args.length} args, expected ${sig.argTypes.length}`, e.loc);
        }
        e.args.forEach((a, i) => {
          checkExpr(a);
          const want = sig.argTypes[i];
          if (want) expectType(a, want, `setIntrinsic ${e.method} arg ${i}`);
        });
        if (!typeEquals(e.type, sig.result)) {
          err(`setIntrinsic ${e.method} must be ${sig.result.kind}, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "call": {
        for (const a of e.args) checkExpr(a);
        const callee = functions.get(e.callee);
        if (!callee) {
          err(`call to undeclared function "${e.callee}"${prunedMethodHint(e.callee, classes)}`, e.loc);
          break;
        }
        if (callee.params.length !== e.args.length) {
          err(`call ${e.callee}: ${e.args.length} args, expected ${callee.params.length}`, e.loc);
        }
        e.args.forEach((a, i) => {
          const p = callee.params[i];
          if (p) expectType(a, p.type, `call ${e.callee} arg ${i}`);
        });
        const expected = callSiteReturnType(callee);
        if (!typeEquals(e.type, expected)) {
          err(`call ${e.callee} type ${e.type.kind} != return ${expected.kind}`, e.loc);
        }
        break;
      }
      case "ffiCall": {
        for (const arg of e.args) checkExpr(arg);
        const entry = ffiByName.get(e.import);
        if (!entry) {
          err(`FFI call to undeclared import "${e.import}"`, e.loc);
          break;
        }
        if (entry.params.length !== e.args.length) {
          err(
            `FFI call ${e.import}: ${e.args.length} args, expected ${entry.params.length}`,
            e.loc,
          );
        }
        e.args.forEach((arg, i) => {
          const cls = entry.params[i];
          if (cls !== undefined) {
            expectType(arg, ffiClassType(cls), `FFI call ${e.import} arg ${i}`);
          }
        });
        const expected = ffiClassType(entry.returns);
        if (!typeEquals(e.type, expected)) {
          err(
            `FFI call ${e.import} type ${e.type.kind} != return class ${entry.returns}`,
            e.loc,
          );
        }
        break;
      }
      case "closure": {
        const target = functions.get(e.fnName);
        if (!target) {
          err(`closure over undeclared function "${e.fnName}"`, e.loc);
          break;
        }
        if (e.type.kind !== "func") {
          err("closure must have func type", e.loc);
          break;
        }
        const wantCaps = target.captures ?? [];
        if (target.captures === undefined && e.captures.length > 0) {
          err(`closure over plain function "${e.fnName}" cannot capture`, e.loc);
        }
        if (e.captures.length !== wantCaps.length) {
          err(`closure ${e.fnName}: ${e.captures.length} captures, expected ${wantCaps.length}`, e.loc);
        }
        e.captures.forEach((id, i) => {
          const local = locals.get(id);
          const want = wantCaps[i];
          if (!local) err(`closure capture of undeclared local "${id}"`, e.loc);
          else if (!local.boxed && !byValueCapturable(local.type)) err(`closure capture "${id}" is not boxed`, e.loc);
          else if (want && !typeEquals(local.type, want.type)) {
            err(`closure capture "${id}" type ${local.type.kind} != ${want.type.kind}`, e.loc);
          }
        });
        // Result func type must match the target's signature. A VARIADIC
        // (rest-marked) type hides one synthetic trailing dyn-array param
        // in the lifted function (the thunk fills it) — the type's
        // declared params plus that one must match.
        if (e.type.kind === "func") {
          const wantRet = callSiteReturnType(target);
          // ISLAND-REST types (restAbi jsval) SPELL their trailing engine
          // array param — the lifted signature matches directly, no
          // hidden slot.
          const hiddenRest = e.type.rest === true && e.type.restAbi !== "jsval";
          const declared = hiddenRest ? target.params.slice(0, -1) : target.params;
          const restOk =
            !hiddenRest ||
            (target.params.length === e.type.params.length + 1 &&
              target.params[target.params.length - 1]!.type.kind === "dyn");
          if (
            !restOk ||
            e.type.params.length !== declared.length ||
            !e.type.params.every((p, i) => typeEquals(p, declared[i]!.type)) ||
            !typeEquals(e.type.ret, wantRet)
          ) {
            err(`closure ${e.fnName}: func type does not match target signature`, e.loc);
          }
        }
        break;
      }
      case "callValue": {
        checkExpr(e.callee);
        for (const a of e.args) checkExpr(a);
        if (e.callee.type.kind !== "func") {
          err(`callValue callee is ${e.callee.type.kind}, not func`, e.loc);
          break;
        }
        const ft = e.callee.type;
        if (ft.params.length !== e.args.length) {
          err(`callValue: ${e.args.length} args, expected ${ft.params.length}`, e.loc);
        }
        e.args.forEach((a, i) => {
          const p = ft.params[i];
          if (p) expectType(a, p, `callValue arg ${i}`);
        });
        if (!typeEquals(e.type, ft.ret)) {
          err(`callValue type ${e.type.kind} != return ${ft.ret.kind}`, e.loc);
        }
        break;
      }
      case "selfRef":
        if (fn.captures === undefined) {
          err("selfRef outside a lifted function", e.loc);
        }
        if (e.type.kind !== "func") err("selfRef must have func type", e.loc);
        break;
      case "new": {
        for (const a of e.args) checkExpr(a);
        const cls = classes.get(e.className);
        if (!cls) {
          err(`new of undeclared class "${e.className}"`, e.loc);
          break;
        }
        if (e.allocOnly) {
          // Allocation alone: no constructor, so no arguments and no ctor check.
          if (e.args.length !== 0) err(`new ${e.className} (allocOnly) takes no arguments`, e.loc);
          if (!typeEquals(e.type, { kind: "object", className: e.className })) {
            err(`new ${e.className} must have that object type`, e.loc);
          }
          break;
        }
        const ctor = functions.get(`%${e.className}.constructor`);
        if (!ctor) {
          err(`new ${e.className}: missing constructor function`, e.loc);
          break;
        }
        // arg 0 is `this` (supplied by the new expr itself)
        if (ctor.params.length !== e.args.length + 1) {
          err(`new ${e.className}: ${e.args.length} args, ctor expects ${ctor.params.length - 1}`, e.loc);
        }
        e.args.forEach((a, i) => {
          const p = ctor.params[i + 1];
          if (p) expectType(a, p.type, `new ${e.className} arg ${i}`);
        });
        if (!typeEquals(e.type, { kind: "object", className: e.className })) {
          err(`new ${e.className} must have that object type`, e.loc);
        }
        break;
      }
      case "fieldGet": {
        checkExpr(e.obj);
        const cls = classes.get(e.className);
        const field = cls?.fields.find((f) => f.name === e.field);
        if (!cls) err(`fieldGet on undeclared class "${e.className}"`, e.loc);
        else if (!field) err(`class ${e.className} has no field "${e.field}"`, e.loc);
        else {
          expectType(e.obj, { kind: "object", className: e.className }, "fieldGet receiver");
          if (e.tagTest) {
            if (e.type.kind !== "bool") err(`fieldGet tagTest must be bool, got ${e.type.kind}`, e.loc);
            const ud = field.type.kind === "union" ? unions.get(field.type.unionId) : undefined;
            if (!ud) err(`fieldGet tagTest on non-union field ${e.className}.${e.field}`, e.loc);
            else if (!Number.isInteger(e.tagTest.tag) || !ud.arms[e.tagTest.tag]) err(`fieldGet tagTest tag ${e.tagTest.tag} out of range for ${e.className}.${e.field}`, e.loc);
          } else if (e.nullTest) {
            if (e.type.kind !== "bool") err(`fieldGet nullTest must be bool, got ${e.type.kind}`, e.loc);
            if (!isRefCounted(field.type)) err(`fieldGet nullTest on non-pointer field ${e.className}.${e.field}`, e.loc);
          } else if (!typeEquals(e.type, field.type)) {
            err(`fieldGet ${e.className}.${e.field} type mismatch`, e.loc);
          }
        }
        break;
      }
      case "promiseVoidWiden": {
        // A promise value flowing into a VOID-promise slot: one C
        // representation, type-only — sound for every inner (awaiting
        // through the slot ignores the fulfillment payload).
        checkExpr(e.value);
        if (e.value.type.kind !== "promise") {
          err("promiseVoidWiden over a non-promise operand", e.loc);
        }
        if (e.type.kind !== "promise" || e.type.inner.kind !== "void") {
          err("promiseVoidWiden must be promise<void>-typed", e.loc);
        }
        break;
      }
      case "mapEraseView": {
        checkExpr(e.value);
        if (e.value.type.kind !== "map" || e.type.kind !== "map") {
          err("mapEraseView between non-map types", e.loc);
        } else if (!typeEquals(e.value.type.key, e.type.key) || e.type.value.kind !== "dyn" || e.value.type.weak === true || e.type.weak === true) {
          err("mapEraseView must keep the key type, produce a dyn-valued map and not involve a weak map", e.loc);
        }
        break;
      }
      case "upcast":
      case "downcast": {
        // A pointer reinterpret is sound exactly between hierarchy
        // relatives: upcast widens a STRICT descendant to an ancestor,
        // downcast (checker-trusted) narrows an ancestor to a STRICT
        // descendant. Upcast additionally widens CLASS VALUES
        // (classval:D → classval:C): the same pointer, type-only — legal
        // exactly when D strictly descends from C AND the two completed
        // constructor ABIs agree (what newValue completion rests on).
        checkExpr(e.value);
        if (e.kind === "upcast" && e.type.kind === "classval" && e.value.type.kind === "classval") {
          const [sub, sup] = [e.value.type.className, e.type.className];
          if (!isStrictSubclass(sub, sup)) {
            err(`upcast: "${sub}" does not extend "${sup}"`, e.loc);
            break;
          }
          const subCtor = functions.get(`%${sub}.constructor`);
          const supCtor = functions.get(`%${sup}.constructor`);
          if (!subCtor || !supCtor) {
            err(`classval upcast: "${sub}"/"${sup}" lack constructor functions`, e.loc);
            break;
          }
          const abiEqual =
            subCtor.params.length === supCtor.params.length &&
            subCtor.params.every((p, i) => i === 0 || typeEquals(p.type, supCtor.params[i]!.type));
          if (!abiEqual) {
            err(`classval upcast: "${sub}" and "${sup}" constructor ABIs differ`, e.loc);
          }
          break;
        }
        if (e.type.kind !== "object" || e.value.type.kind !== "object") {
          err(`${e.kind} between non-class types`, e.loc);
          break;
        }
        const [sub, sup] =
          e.kind === "upcast"
            ? [e.value.type.className, e.type.className]
            : [e.type.className, e.value.type.className];
        // The DUPLEX WIDENING is the one non-extends pointer reinterpret
        // admitted here: Node's Duplex implements Writable without
        // inheriting it, the five stream classes share one runtime layout,
        // and the frontend builds the node through the SAME predicate.
        // UPCAST only — a `%Writable` slot narrowing back to a Duplex is
        // an unchecked downcast, which stays rejected.
        if (
          !isStrictSubclass(sub, sup) &&
          !(e.kind === "upcast" && streamDuplexWidensToWritable(sub, sup, isStrictSubclass))
        ) {
          err(`${e.kind}: "${sub}" does not extend "${sup}"`, e.loc);
        }
        break;
      }
      case "classRef": {
        const cls = classes.get(e.className);
        if (!cls) {
          err(`classRef to undeclared class "${e.className}"`, e.loc);
          break;
        }
        if (cls.runtime) {
          err(`classRef to runtime-provided class "${e.className}"`, e.loc);
        }
        if (cls.jsName === undefined) {
          err(`classRef to "${e.className}" without a jsName (the class object's .name)`, e.loc);
        }
        // A class value can always be constructed through — the frontend
        // notes the constructor edge at every classRef, so the emitted
        // thunk has a body to call.
        if (!functions.has(`%${e.className}.constructor`)) {
          err(`classRef to "${e.className}" without its constructor function`, e.loc);
        }
        if (!typeEquals(e.type, { kind: "classval", className: e.className })) {
          err(`classRef to "${e.className}" must have that classval type`, e.loc);
        }
        break;
      }
      case "newValue": {
        checkExpr(e.callee);
        for (const a of e.args) checkExpr(a);
        if (e.callee.type.kind !== "classval") {
          err(`newValue callee must be a class value, got ${e.callee.type.kind}`, e.loc);
          break;
        }
        const cls = e.callee.type.className;
        const ctor = functions.get(`%${cls}.constructor`);
        if (!ctor) {
          err(`newValue on "${cls}": missing constructor function`, e.loc);
          break;
        }
        // Count-exact against the static class's completed ABI (every
        // value legally in the slot shares it — the upcast rule).
        if (ctor.params.length !== e.args.length + 1) {
          err(`newValue on "${cls}": ${e.args.length} args, ctor expects ${ctor.params.length - 1}`, e.loc);
        }
        e.args.forEach((a, i) => {
          const p = ctor.params[i + 1];
          if (p) expectType(a, p.type, `newValue on "${cls}" arg ${i}`);
        });
        if (!typeEquals(e.type, { kind: "object", className: cls })) {
          err(`newValue on "${cls}" must have that object type`, e.loc);
        }
        break;
      }
      case "instanceOfValue": {
        checkExpr(e.value);
        checkExpr(e.classValue);
        if (e.type.kind !== "bool") err("instanceOfValue must be bool", e.loc);
        if (e.classValue.type.kind !== "classval") {
          err(`instanceOfValue target must be a class value, got ${e.classValue.type.kind}`, e.loc);
          break;
        }
        // Both sides must be hierarchy members: the operand needs a vt
        // word to read; a standalone target class has one possible value
        // and the frontend folds it statically.
        if (!hierarchy.has(e.classValue.type.className)) {
          err(`instanceOfValue against standalone class "${e.classValue.type.className}"`, e.loc);
        }
        if (e.value.type.kind !== "object" || !hierarchy.has(e.value.type.className)) {
          err("instanceOfValue operand is not a hierarchy class instance", e.loc);
        }
        break;
      }
      case "instanceOf": {
        checkExpr(e.value);
        if (e.type.kind !== "bool") err("instanceOf must be bool", e.loc);
        if (!hierarchy.has(e.className)) {
          err(`instanceOf against non-hierarchy class "${e.className}"`, e.loc);
        }
        if (e.value.type.kind !== "object" || !hierarchy.has(e.value.type.className)) {
          err("instanceOf operand is not a hierarchy class instance", e.loc);
        }
        break;
      }
      case "virtualCall": {
        // args[0] is the receiver, typed exactly as the static class; the
        // call is well-formed against the NEAREST declaration at/above it,
        // and dynamic dispatch must be reachable: some strict descendant
        // overrides the method (otherwise the frontend devirtualizes).
        for (const a of e.args) checkExpr(a);
        const recv = e.args[0];
        if (!recv || !typeEquals(recv.type, { kind: "object", className: e.className })) {
          err(`virtualCall receiver must be object:${e.className}`, e.loc);
          break;
        }
        // The nearest declaration may be ABSTRACT (no function): the call
        // is then well-formed against any concrete override below — the
        // frontend's override rule makes every VTABLE ENTRY ABI-identical,
        // so any one of them carries the slot's signature. An entry is the
        // method function itself, or — where the override WIDENED (trailing
        // optional parameters, a return the slot's `unknown` boxes) — the
        // synthesized thunk `%C.m%vt`, which is the one spelled at the slot.
        const entryFn = (className: string): IrFunction | undefined =>
          functions.get(`%${className}.${e.method}%vt`) ?? functions.get(`%${className}.${e.method}`);
        let declared = false;
        let impl: IrFunction | undefined;
        for (let c = classes.get(e.className); c; c = c.base !== undefined ? classes.get(c.base) : undefined) {
          if (c.methods?.includes(e.method)) {
            declared = true;
            if (!c.abstractMethods?.includes(e.method)) {
              impl = entryFn(c.name);
              break;
            }
          }
        }
        if (!declared) {
          err(`virtualCall ${e.className}.${e.method}: no declaration on the base chain`, e.loc);
          break;
        }
        const concreteBelow = [...classes.values()].filter(
          (c) =>
            c.methods?.includes(e.method) &&
            !c.abstractMethods?.includes(e.method) &&
            isStrictSubclass(c.name, e.className),
        );
        if (concreteBelow.length === 0) {
          err(`virtualCall ${e.className}.${e.method}: no concrete override below the static class`, e.loc);
        }
        impl ??= concreteBelow.map((c) => entryFn(c.name)).find((f) => f !== undefined);
        if (!impl) {
          err(`virtualCall ${e.className}.${e.method}: no implementation function exists`, e.loc);
          break;
        }
        if (impl.params.length !== e.args.length) {
          err(`virtualCall ${e.className}.${e.method}: ${e.args.length} args, method expects ${impl.params.length}`, e.loc);
        }
        e.args.slice(1).forEach((a, i) => {
          const p = impl.params[i + 1];
          if (p) expectType(a, p.type, `virtualCall ${e.className}.${e.method} arg ${i}`);
        });
        if (!typeEquals(e.type, callSiteReturnType(impl))) {
          err(`virtualCall ${e.className}.${e.method} result type mismatch`, e.loc);
        }
        break;
      }
      case "recordLit": {
        if (e.type.kind !== "record") {
          err(`recordLit must be record-typed, got ${e.type.kind}`, e.loc);
          break;
        }
        const shape = records.get(e.type.shapeId);
        if (!shape) {
          err(`recordLit of undeclared shape "${e.type.shapeId}"`, e.loc);
          break;
        }
        const want = new Map(shape.fields.map((f) => [f.name, f.type]));
        const seen = new Set<string>();
        for (const f of e.fields) {
          checkExpr(f.value);
          if (f.viewLazy === true) {
            if (shape.view !== true || !want.has(f.name)) err(`recordLit lazy entry "${f.name}" needs a view-capable shape that declares it`, e.loc);
            seen.add(f.name);
            continue;
          }
          if (f.viewSlot === true) {
            if (shape.view !== true) err(`recordLit view-slot entry on shape ${shape.id}, which carries no view member`, e.loc);
            else expectType(f.value, DYN, "recordLit view-slot entry");
            continue;
          }
          if (seen.has(f.name)) err(`recordLit initializes field "${f.name}" twice`, e.loc);
          seen.add(f.name);
          if (f.drop) {
            // A mapping-dropped field (the PromiseSettledResult honest
            // subset): evaluated, never stored — it must NOT name a
            // declared field (that would silently drop a real store),
            // and its value may be any type, void included.
            if (f.overflow) err(`recordLit drop entry "${f.name}" flagged overflow too`, e.loc);
            if (want.has(f.name)) {
              err(`recordLit drop entry "${f.name}" shadows a declared field of shape ${shape.id}`, e.loc);
            }
            continue;
          }
          if (f.overflow) {
            // Overflow entries exist only on index-signature shapes, name
            // no declared field, and carry the index-value type exactly
            // (the frontend converts/coerces before constructing).
            if (!shape.indexValue) {
              err(`recordLit overflow entry "${f.name}" on non-index-signature shape ${shape.id}`, e.loc);
            } else if (want.has(f.name)) {
              err(`recordLit overflow entry "${f.name}" shadows a declared field`, e.loc);
            } else {
              expectType(f.value, shape.indexValue, `recordLit overflow entry "${f.name}"`);
            }
            continue;
          }
          const ft = want.get(f.name);
          if (!ft) err(`shape ${shape.id} has no field "${f.name}"`, e.loc);
          else expectType(f.value, ft, `recordLit field "${f.name}"`);
          if (f.ownIf !== undefined) {
            checkExpr(f.ownIf);
            if (f.ownIf.type.kind !== "bool") err(`recordLit ownIf of "${f.name}" must be bool, got ${f.ownIf.type.kind}`, e.loc);
            if (f.own === true) err(`recordLit field "${f.name}" is both own and ownIf`, e.loc);
          }
        }
        if (e.ownmask === true) {
          // The COMPLETED literal (recordWidthHelper's required-absent
          // arm). It is the one literal allowed to name fewer fields than
          // the shape declares, and every fence here is about the mask
          // being able to say so: the shape must have ARMED the mask (the
          // backends size the struct from the flag, so byte 0 would be a
          // store past the end otherwise), it must carry `reqabsent` (which
          // is what makes the READ of an unwritten slot throw instead of
          // handing out the allocator's zero), and each omitted field must
          // take a BIT - an internal slot takes none, so "not own" would
          // have no spelling for it and the omission no representation.
          if (!shape.ownmask) {
            err(`recordLit establishes the own-key mask of shape ${shape.id}, which is not armed`, e.loc);
          }
          if (!shape.reqabsent) {
            err(`recordLit establishes the own-key mask of shape ${shape.id}, which is not reqabsent`, e.loc);
          }
          for (const sf of shape.fields) {
            if (seen.has(sf.name)) continue;
            if (ownMaskBit(shape, sf.name) === null || internalSlotFields(shape).includes(sf.name)) {
              err(`recordLit omits field "${sf.name}" of shape ${shape.id}, which takes no own-key bit`, e.loc);
            }
          }
        } else if (e.fields.filter((f) => !f.overflow && !f.drop && f.viewSlot !== true).length !== shape.fields.length) {
          err(`recordLit does not initialize every field of shape ${shape.id}`, e.loc);
        }
        if (e.ordIx !== undefined && e.ordIx > 0 && !shape.keyOrders) {
          err(`recordLit names key order ${e.ordIx} of shape ${shape.id}, which has a single order`, e.loc);
        }
        if (e.ordIxExpr) {
          checkExpr(e.ordIxExpr);
          if (e.ordIxExpr.type.kind !== "f64") err(`recordLit ordIxExpr must be a number, got ${e.ordIxExpr.type.kind}`, e.loc);
          if (!shape.keyOrders) err(`recordLit names a key order of shape ${shape.id}, which has a single order`, e.loc);
        }
        if (e.toStr) {
          // The hidden per-instance toString slot: a zero-argument
          // string-returning closure, and only on a shape that ARMED the
          // slot (the backends size the struct from the flag, so a fill
          // into an unarmed shape would be a store past the end).
          checkExpr(e.toStr);
          if (!shape.tostr) {
            err(`recordLit fills the toString slot of shape ${shape.id}, which is not armed`, e.loc);
          }
          const st = e.toStr.type;
          if (st.kind !== "func" || st.rest === true || st.params.length !== 0 || st.ret.kind !== "string") {
            err(`recordLit toString slot must be a zero-argument string-returning closure, got ${st.kind}`, e.loc);
          }
        }
        break;
      }
      case "recordGet": {
        checkExpr(e.obj);
        const shape = records.get(e.shapeId);
        const field = shape?.fields.find((f) => f.name === e.field);
        if (!shape) err(`recordGet on undeclared shape "${e.shapeId}"`, e.loc);
        else if (!field) err(`shape ${e.shapeId} has no field "${e.field}"`, e.loc);
        else {
          expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordGet receiver");
          if (!typeEquals(e.type, field.type)) {
            err(`recordGet ${e.shapeId}.${e.field} type mismatch`, e.loc);
          }
        }
        break;
      }
      case "recordSlotFilled": {
        checkExpr(e.obj);
        const shape = records.get(e.shapeId);
        const field = shape?.fields.find((f) => f.name === e.field);
        if (!shape) err(`recordSlotFilled on undeclared shape "${e.shapeId}"`, e.loc);
        else if (!field) err(`shape ${e.shapeId} has no field "${e.field}"`, e.loc);
        else {
          expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordSlotFilled receiver");
          if (e.type.kind !== "bool") err(`recordSlotFilled must be bool, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "recordOrd": {
        checkExpr(e.obj);
        if (e.idx) checkExpr(e.idx);
        const shape = records.get(e.shapeId);
        if (!shape?.keyList) err(`recordOrd on shape "${e.shapeId}" without a key list`, e.loc);
        else {
          expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordOrd receiver");
          if ((e.op === "has" || e.op === "note" || e.op === "isAt") && (e.ord === undefined || e.type.kind !== "bool")) err("recordOrd has/note needs an ordinal and a bool type", e.loc);
          if (e.op === "isAt" && e.idx === undefined) err("recordOrd isAt needs an index", e.loc);
          if (e.op === "at" && (e.idx === undefined || e.type.kind !== "f64")) err("recordOrd at needs an index and a number type", e.loc);
          if (e.op === "count" && e.type.kind !== "f64") err("recordOrd count must be a number", e.loc);
          if (e.op === "empty" && e.type.kind !== "bool") err("recordOrd empty must be a bool", e.loc);
        }
        break;
      }
      case "recordKeyOrderIs": {
        checkExpr(e.obj);
        const shape = records.get(e.shapeId);
        if (!shape?.keyOrders) err(`recordKeyOrderIs on shape "${e.shapeId}" with a single key order`, e.loc);
        else {
          expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordKeyOrderIs receiver");
          if (e.ix < 0 || e.ix >= shape.keyOrders.length) err(`recordKeyOrderIs index ${e.ix} out of range`, e.loc);
          if (e.type.kind !== "bool") err(`recordKeyOrderIs must be bool, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "recordKeyPresent": {
        checkExpr(e.obj);
        const shape = records.get(e.shapeId);
        const field = shape?.fields.find((f) => f.name === e.field);
        if (!shape) err(`recordKeyPresent on undeclared shape "${e.shapeId}"`, e.loc);
        else if (!field) err(`shape ${e.shapeId} has no field "${e.field}"`, e.loc);
        else {
          expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordKeyPresent receiver");
          if (e.type.kind !== "bool") err(`recordKeyPresent must be bool, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "runKindAt": {
        // THE MIXED RUN's kind table: an f64 index into a non-empty table of small integers (ir/field-run-loops.ts).
        checkExpr(e.index);
        if (e.index.type.kind !== "f64") err(`runKindAt index must be f64, got ${e.index.type.kind}`, e.loc);
        if (e.index.kind === "numLit" && (!Number.isInteger(e.index.value) || e.index.value < 0 || e.index.value >= e.kinds.length)) {
          err(`runKindAt constant index ${e.index.value} is outside the table of ${e.kinds.length} kind(s)`, e.loc);
        }
        if (e.kinds.length === 0) err(`runKindAt over an empty table`, e.loc);
        if (e.kinds.some((k) => !Number.isInteger(k) || k < 0 || k > 255)) err(`runKindAt table has an entry outside [0, 256)`, e.loc);
        if (e.type.kind !== "f64") err(`runKindAt must be f64, got ${e.type.kind}`, e.loc);
        break;
      }
      case "recordGetAt":
      case "recordKeyPresentAt":
      case "runKeyAt": {
        // THE FIELD-RUN LOOP's reads (ir/field-run-loops.ts). A run is a non-empty list of DISTINCT field names of one shape; a recordGetAt run's fields all have the node's
        // type. The index is an f64 and, when it is a constant, an integer inside the run: a loop that could read past the table is malformed, not undefined behaviour.
        checkExpr(e.index);
        if (e.index.type.kind !== "f64") err(`${e.kind} index must be f64, got ${e.index.type.kind}`, e.loc);
        if (e.index.kind === "numLit" && (!Number.isInteger(e.index.value) || e.index.value < 0 || e.index.value >= e.run.length)) {
          err(`${e.kind} constant index ${e.index.value} is outside the run of ${e.run.length} field(s)`, e.loc);
        }
        if (e.run.length === 0) err(`${e.kind} over an empty run`, e.loc);
        if (new Set(e.run).size !== e.run.length) err(`${e.kind} run names a field twice`, e.loc);
        if (e.kind === "runKeyAt") {
          if (e.type.kind !== "string") err(`runKeyAt must be string, got ${e.type.kind}`, e.loc);
          break;
        }
        checkExpr(e.obj);
        const shape = records.get(e.shapeId);
        if (!shape) {
          err(`${e.kind} on undeclared shape "${e.shapeId}"`, e.loc);
          break;
        }
        expectType(e.obj, { kind: "record", shapeId: e.shapeId }, `${e.kind} receiver`);
        for (const name of e.run) {
          const f = shape.fields.find((x) => x.name === name);
          if (!f) err(`shape ${e.shapeId} has no field "${name}" (${e.kind} run)`, e.loc);
          else if (e.kind === "recordGetAt" && !typeEquals(f.type, e.type)) {
            err(`${e.kind} run field "${name}" has type ${f.type.kind}, not the node's ${e.type.kind}`, e.loc);
          }
        }
        if (e.kind === "recordKeyPresentAt") {
          const f0 = shape.fields.find((x) => x.name === e.run[0]);
          for (const name of e.run) {
            const f = shape.fields.find((x) => x.name === name);
            if (f0 && f && !typeEquals(f.type, f0.type)) err(`recordKeyPresentAt run field "${name}" differs in type from "${e.run[0]}"`, e.loc);
          }
        }
        if (e.kind === "recordKeyPresentAt" && e.type.kind !== "bool") err(`recordKeyPresentAt must be bool, got ${e.type.kind}`, e.loc);
        break;
      }
      case "recordOvfSpread": {
        checkExpr(e.obj);
        const shape = records.get(e.shapeId);
        if (!shape) err(`recordOvfSpread on undeclared shape "${e.shapeId}"`, e.loc);
        else if (shape.indexValue?.kind !== "dyn") err(`recordOvfSpread on ${e.shapeId}: no dyn overflow`, e.loc);
        expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordOvfSpread receiver");
        for (const p of e.parts) {
          if (p.src === null) continue;
          checkExpr(p.src);
          if (p.src.type.kind !== "record") err("recordOvfSpread source must be a record", e.loc);
        }
        if (e.type.kind !== "void") err(`recordOvfSpread must be void, got ${e.type.kind}`, e.loc);
        break;
      }
      case "recordViewSync": {
        checkExpr(e.obj);
        const shape = records.get(e.shapeId);
        if (!shape) err(`recordViewSync on undeclared shape "${e.shapeId}"`, e.loc);
        else {
          expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordViewSync receiver");
          if (shape.view !== true) err(`recordViewSync on shape ${e.shapeId}, which carries no view member`, e.loc);
          if (e.type.kind !== "void") err(`recordViewSync must be void, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "recordIsView":
      case "recordView": {
        checkExpr(e.obj);
        const shape = records.get(e.shapeId);
        if (!shape) err(`${e.kind} on undeclared shape "${e.shapeId}"`, e.loc);
        else {
          expectType(e.obj, { kind: "record", shapeId: e.shapeId }, `${e.kind} receiver`);
          if (shape.view !== true) err(`${e.kind} on shape ${e.shapeId}, which carries no view member`, e.loc);
          const want = e.kind === "recordIsView" ? "bool" : "dyn";
          if (e.type.kind !== want) err(`${e.kind} must be ${want}, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "recordHasSrc":
      case "recordSrcGet":
      case "recordSrcPresent":
      case "recordSrcSet": {
        checkExpr(e.obj);
        if (e.kind === "recordSrcSet") checkExpr(e.value);
        const shape = records.get(e.shapeId);
        if (!shape) err(`${e.kind} on undeclared shape "${e.shapeId}"`, e.loc);
        else {
          expectType(e.obj, { kind: "record", shapeId: e.shapeId }, `${e.kind} receiver`);
          if (shape.view !== true) err(`${e.kind} on shape ${e.shapeId}, which carries no view member`, e.loc);
          if (e.kind === "recordHasSrc") {
            if (e.type.kind !== "bool") err(`recordHasSrc must be bool, got ${e.type.kind}`, e.loc);
          } else {
            const f = shape.fields.find((x) => x.name === e.field);
            if (!f) err(`${e.kind} of unknown field ${e.shapeId}.${e.field}`, e.loc);
            else if (e.kind === "recordSrcGet") expectType(e, f.type, "recordSrcGet result");
            else if (e.kind === "recordSrcPresent") { if (e.type.kind !== "bool") err(`recordSrcPresent must be bool, got ${e.type.kind}`, e.loc); }
            else {
              expectType(e.value, f.type, "recordSrcSet value");
              if (e.type.kind !== "void") err(`recordSrcSet must be void, got ${e.type.kind}`, e.loc);
            }
          }
        }
        break;
      }
      case "recordSrcIs":
      case "recordSrcOf": {
        checkExpr(e.obj);
        expectType(e.obj, { kind: "record", shapeId: e.viewShapeId }, `${e.kind} view`);
        if (records.get(e.viewShapeId)?.view !== true) err(`${e.kind} of shape ${e.viewShapeId}, which carries no view member`, e.loc);
        if (!records.get(e.srcShapeId)) err(`${e.kind} over an undeclared shape "${e.srcShapeId}"`, e.loc);
        expectType(e, e.kind === "recordSrcIs" ? BOOL : { kind: "record", shapeId: e.srcShapeId }, `${e.kind} result`);
        break;
      }
      case "recordSrcView": {
        checkExpr(e.src);
        const to = records.get(e.shapeId);
        // A CLASS source is spelled "%class:<Name>": its data fields are the instance struct's, its methods have no source slot.
        if (e.srcShapeId.startsWith("%class:")) {
          const cls = classes.get(e.srcShapeId.slice(7));
          if (!to || !cls) err(`recordSrcView over an undeclared class source "${e.srcShapeId}" -> "${e.shapeId}"`, e.loc);
          else {
            expectType(e.src, { kind: "object", className: cls.name }, "recordSrcView class source");
            if (to.view !== true) err(`recordSrcView into shape ${e.shapeId}, which carries no view member`, e.loc);
            for (const f of to.fields) {
              const cf = cls.fields.find((x) => x.name === f.name);
              if (cf !== undefined) {
                if (typeKey(cf.type) !== typeKey(f.type)) err(`recordSrcView: class field ${f.name} changes type`, e.loc);
              } else if (f.type.kind !== "func" && !(f.type.kind === "union" && (unions.get(f.type.unionId)?.arms ?? []).some((a) => a.kind === "func" || a.kind === "undefinedT"))) err(`recordSrcView: ${cls.name} has no field ${f.name} and the member is not a method slot (a function, or an optional member)`, e.loc);
            }
            expectType(e, { kind: "record", shapeId: e.shapeId }, "recordSrcView result");
          }
          break;
        }
        const from = records.get(e.srcShapeId);
        if (!to || !from) err(`recordSrcView over an undeclared shape "${e.srcShapeId}" -> "${e.shapeId}"`, e.loc);
        else {
          expectType(e.src, { kind: "record", shapeId: e.srcShapeId }, "recordSrcView source");
          if (to.view !== true) err(`recordSrcView into shape ${e.shapeId}, which carries no view member`, e.loc);
          for (const f of to.fields) {
            const sf = from.fields.find((x) => x.name === f.name);
            if (!sf) err(`recordSrcView: ${e.srcShapeId} has no field ${f.name}`, e.loc);
            else if (typeKey(sf.type) !== typeKey(f.type) && !(sf.type.kind === "record" && f.type.kind === "record" && e.conv?.some((c) => c.field === f.name) === true)) err(`recordSrcView: field ${f.name} changes type`, e.loc);
          }
          expectType(e, { kind: "record", shapeId: e.shapeId }, "recordSrcView result");
        }
        break;
      }
      case "recordNullProto": {
        checkExpr(e.obj);
        const shape = records.get(e.shapeId);
        if (!shape) err(`recordNullProto on undeclared shape "${e.shapeId}"`, e.loc);
        else {
          expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordNullProto receiver");
          if (e.type.kind !== "bool") err(`recordNullProto must be bool, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "recordProtoHasKey": {
        checkExpr(e.obj);
        checkExpr(e.key);
        const shape = records.get(e.shapeId);
        if (!shape) err(`recordProtoHasKey on undeclared shape "${e.shapeId}"`, e.loc);
        else {
          expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordProtoHasKey receiver");
          expectType(e.key, STRING, "recordProtoHasKey key");
          if (e.type.kind !== "bool") err(`recordProtoHasKey must be bool, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "recordKeyGet": {
        checkExpr(e.obj);
        checkExpr(e.key);
        const shape = records.get(e.shapeId);
        if (!shape) {
          err(`recordKeyGet on undeclared shape "${e.shapeId}"`, e.loc);
          break;
        }
        if (shape.tuple) err(`recordKeyGet on tuple shape ${e.shapeId}`, e.loc);
        expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordKeyGet receiver");
        expectType(e.key, STRING, "recordKeyGet key");
        // Every reachable value must SURFACE as the result type: identity,
        // an arm of a union result, or (dyn results) a dyn conversion —
        // the frontend's recordKeyResultOk mirror. overflowOnly reads (a
        // literal key naming no declared field) skip the declared check
        // and require the overflow to exist.
        const surfaces = (t: IrType): boolean =>
          typeEquals(t, e.type) ||
          (e.type.kind === "union" &&
            (unions.get(e.type.unionId)?.arms.some((a) => typeEquals(a, t)) ?? false)) ||
          (e.type.kind === "dyn" && canConvertToDyn(t, (id) => records.get(id), (id) => unions.get(id)));
        if (e.overflowOnly && !shape.indexValue) {
          err(`recordKeyGet on ${e.shapeId}: overflowOnly read of a shape without an index signature`, e.loc);
        }
        if (!e.overflowOnly && !shape.fields.every((f) => surfaces(f.type))) {
          err(`recordKeyGet on ${e.shapeId}: a declared field cannot surface as the result type`, e.loc);
        }
        // A dyn RESULT over a non-dyn overflow is legal exactly when the
        // overflow value converts (the toDyn walker's domain) — the read
        // AT THE DESTINATION'S WIDTH, which is how an absent key answers
        // JS's undefined instead of trapping.
        if (shape.indexValue && !surfaces(shape.indexValue)) {
          err(`recordKeyGet on ${e.shapeId}: the overflow value cannot surface as the result type`, e.loc);
        }
        break;
      }
      case "recordOvfKeys": {
        checkExpr(e.obj);
        const shape = records.get(e.shapeId);
        if (!shape) {
          err(`recordOvfKeys on undeclared shape "${e.shapeId}"`, e.loc);
          break;
        }
        if (!shape.indexValue) err(`recordOvfKeys on ${e.shapeId}: no index signature`, e.loc);
        expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordOvfKeys receiver");
        if (e.type.kind !== "array" || e.type.elem.kind !== "string") {
          err("recordOvfKeys must be string[]", e.loc);
        }
        break;
      }
      case "recordOvfHas": {
        checkExpr(e.obj);
        checkExpr(e.key);
        const shape = records.get(e.shapeId);
        if (!shape) {
          err(`recordOvfHas on undeclared shape "${e.shapeId}"`, e.loc);
          break;
        }
        if (!shape.indexValue) err(`recordOvfHas on ${e.shapeId}: no index signature`, e.loc);
        expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordOvfHas receiver");
        expectType(e.key, STRING, "recordOvfHas key");
        if (e.type.kind !== "bool") err("recordOvfHas must be bool", e.loc);
        break;
      }
      case "recordOvfSlots": {
        checkExpr(e.obj);
        const shape = records.get(e.shapeId);
        if (!shape) {
          err(`recordOvfSlots on undeclared shape "${e.shapeId}"`, e.loc);
          break;
        }
        if (!shape.indexValue) err(`recordOvfSlots on ${e.shapeId}: no index signature`, e.loc);
        expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordOvfSlots receiver");
        if (e.type.kind !== "array" || e.type.elem.kind !== "f64") {
          err("recordOvfSlots must be f64[]", e.loc);
        }
        break;
      }
      case "recordOvfSlotGet": {
        checkExpr(e.obj);
        checkExpr(e.slot);
        expectType(e.slot, F64, "recordOvfSlotGet slot");
        const shape = records.get(e.shapeId);
        if (!shape) {
          err(`recordOvfSlotGet on undeclared shape "${e.shapeId}"`, e.loc);
          break;
        }
        if (!shape.indexValue) {
          err(`recordOvfSlotGet on ${e.shapeId}: no index signature`, e.loc);
          break;
        }
        expectType(e.obj, { kind: "record", shapeId: e.shapeId }, "recordOvfSlotGet receiver");
        if (e.part === "key") {
          if (e.type.kind !== "string") err("recordOvfSlotGet key must be string", e.loc);
        } else if (!typeEquals(e.type, shape.indexValue)) {
          err(`recordOvfSlotGet value ${e.type.kind} != index value ${shape.indexValue.kind}`, e.loc);
        }
        break;
      }
      case "dynFrom": {
        if (e.type.kind !== "dyn") err(`dynFrom must be dyn-typed, got ${e.type.kind}`, e.loc);
        // A bare unit literal is legal exactly here (like unionWrap): the
        // dyn has first-class undefined/null values.
        if (e.value.kind === "unitLit") {
          const want = e.value.unit === "undefined" ? "undefinedT" : "nullT";
          if (e.value.type.kind !== want) {
            err(`unitLit '${e.value.unit}' typed ${e.value.type.kind}`, e.loc);
          }
          break;
        }
        checkExpr(e.value);
        // A VOID operand is legal (like unitLit, and like unionWrap's
        // void-payload rule): a void call/await has no value to convert, so
        // the backends evaluate it for its EFFECTS and produce the undefined
        // dyn value. Kept out of canConvertToDyn on purpose — that predicate
        // answers for composite MEMBERS, and no record field, array element
        // or union arm is ever void.
        if (e.value.type.kind === "void") break;
        // Domain: JSON-safe, bytes<u8> (the checked-dynamic tree's bytes kind — payload
        // copied), an undefined-armed union of JSON-safe arms (the
        // undefined arm becomes the undefined dyn value), or a BOXABLE
        // function type (the checked-dynamic tree's function kind — canConvertToDyn folds
        // all four in).
        const vt = e.value.type;
        if (
          !canConvertToDyn(vt, (id) => records.get(id), (id) => unions.get(id)) &&
          !(vt.kind === "classval" && canBoxClassIntoDyn(vt.className))
        ) {
          err(`dynFrom of non-dyn-convertible type ${vt.kind}`, e.loc);
        }
        break;
      }
      case "dynFromJsval": {
        // The jsval→dyn crossing: exactly a jsval operand into a dyn
        // result (the by-reference island wrap; scalars normalize at
        // runtime).
        checkExpr(e.value);
        if (e.type.kind !== "dyn") err(`dynFromJsval must be dyn-typed, got ${e.type.kind}`, e.loc);
        if (e.value.type.kind !== "jsval") {
          err(`dynFromJsval operand must be jsval, got ${e.value.type.kind}`, e.loc);
        }
        break;
      }
      case "dynCall": {
        checkExpr(e.callee);
        expectType(e.callee, DYN, "dynCall callee");
        if (e.type.kind !== "dyn") err(`dynCall must be dyn-typed, got ${e.type.kind}`, e.loc);
        for (const a of e.args) {
          checkExpr(a);
          if (a.type.kind !== "dyn") err(`dynCall argument of kind ${a.type.kind} (must be dyn)`, e.loc);
        }
        // The runtime-arity form: spread entries point into args (their
        // dyn values flatten at the call), strictly increasing.
        if (e.spreads !== undefined) {
          if (e.spreads.length === 0) err("dynCall spreads must be non-empty when present", e.loc);
          let prev = -1;
          for (const s of e.spreads) {
            if (!Number.isInteger(s.arg) || s.arg < 0 || s.arg >= e.args.length) {
              err(`dynCall spread index ${s.arg} out of range`, e.loc);
            }
            if (s.arg <= prev) err("dynCall spread indices must be strictly increasing", e.loc);
            prev = s.arg;
          }
        }
        break;
      }
      case "dynInvoke": {
        checkExpr(e.recv);
        expectType(e.recv, DYN, "dynInvoke receiver");
        if (e.type.kind !== "dyn") err(`dynInvoke must be dyn-typed, got ${e.type.kind}`, e.loc);
        // The ELEMENT spelling's runtime key: a STRING, reduced by the
        // lowering with the same rule the keyed read uses. Anything else
        // would mean the two spellings can name different members.
        if (e.methodKey !== undefined) {
          checkExpr(e.methodKey);
          if (e.methodKey.type.kind !== "string") {
            err(`dynInvoke methodKey of kind ${e.methodKey.type.kind} (must be string)`, e.loc);
          }
        }
        for (const a of e.args) {
          checkExpr(a);
          if (a.type.kind !== "dyn") err(`dynInvoke argument of kind ${a.type.kind} (must be dyn)`, e.loc);
        }
        break;
      }
      case "dynObjLit":
        if (e.type.kind !== "dyn") err(`dynObjLit must be dyn-typed, got ${e.type.kind}`, e.loc);
        for (const f of e.fields ?? []) {
          checkExpr(f.key);
          if (f.key.type.kind !== "string") err(`dynObjLit key of kind ${f.key.type.kind} (must be string)`, e.loc);
          checkExpr(f.value);
          if (f.value.type.kind !== "dyn") err(`dynObjLit field value of kind ${f.value.type.kind} (must be dyn)`, e.loc);
        }
        break;
      case "dynArrLit": {
        if (e.type.kind !== "dyn") err(`dynArrLit must be dyn-typed, got ${e.type.kind}`, e.loc);
        for (const el of e.elems) {
          checkExpr(el);
          if (el.type.kind !== "dyn") err(`dynArrLit element of kind ${el.type.kind} (must be dyn)`, e.loc);
        }
        // A spread index names an element that FLATTENS; out-of-range or
        // duplicated indices would silently drop or duplicate an argument
        // at the one place in the compiler where arity is a runtime fact,
        // which is the worst outcome this construct has.
        const seen = new Set<number>();
        for (const s of e.spreads ?? []) {
          if (!Number.isInteger(s.at) || s.at < 0 || s.at >= e.elems.length) {
            err(`dynArrLit spread index ${s.at} out of range (${e.elems.length} elements)`, e.loc);
          }
          if (seen.has(s.at)) err(`dynArrLit spread index ${s.at} listed twice`, e.loc);
          seen.add(s.at);
        }
        break;
      }
      case "dynMapNew": {
        if (e.type.kind !== "dyn") err(`dynMapNew must be dyn-typed, got ${e.type.kind}`, e.loc);
        if (e.seed !== undefined) {
          checkExpr(e.seed);
          if (e.seed.type.kind !== "dyn") err(`dynMapNew seed of kind ${e.seed.type.kind} (must be dyn)`, e.loc);
        }
        break;
      }
      case "dynArrNew": {
        if (e.type.kind !== "dyn") err(`dynArrNew must be dyn-typed, got ${e.type.kind}`, e.loc);
        checkExpr(e.arg);
        // f64 is the statically-known LENGTH; dyn is the undecided
        // one-argument constructor, which asks the runtime value.
        if (e.arg.type.kind !== "f64" && e.arg.type.kind !== "dyn") {
          err(`dynArrNew argument of kind ${e.arg.type.kind} (must be f64 or dyn)`, e.loc);
        }
        break;
      }
      case "unionWrap": {
        // A unitLit is legal exactly HERE: validate it inline (checkExpr
        // rejects bare ones) — the unit spelling must agree with its type,
        // and the generic arm/type agreement below covers the rest.
        if (e.value.kind === "unitLit") {
          const want = e.value.unit === "undefined" ? "undefinedT" : "nullT";
          if (e.value.type.kind !== want) {
            err(`unitLit '${e.value.unit}' typed ${e.value.type.kind}`, e.loc);
          }
        } else {
          checkExpr(e.value);
          if (isUnitType(e.value.type)) {
            err(`unionWrap of a non-literal unit value (${e.value.kind})`, e.loc);
          }
        }
        const def = unions.get(e.unionId);
        if (!def) {
          err(`unionWrap of undeclared union "${e.unionId}"`, e.loc);
          break;
        }
        if (!typeEquals(e.type, { kind: "union", unionId: e.unionId })) {
          err(`unionWrap type ${e.type.kind} != union ${e.unionId}`, e.loc);
        }
        const arm = def.arms[e.tag];
        if (!Number.isInteger(e.tag) || !arm) {
          err(`unionWrap tag ${e.tag} out of range for union ${e.unionId}`, e.loc);
        } else if (e.value.type.kind === "void") {
          // A VOID payload: the backends evaluate the operand for its
          // effects and produce the interned unit instance — legal only
          // against the undefined arm (JS's void value IS undefined).
          if (arm.kind !== "undefinedT") {
            err(`unionWrap of a void value against non-undefined arm ${e.tag} of ${e.unionId}`, e.loc);
          }
        } else if (!typeEquals(e.value.type, arm)) {
          err(`unionWrap value ${e.value.type.kind} != arm ${e.tag} of ${e.unionId}`, e.loc);
        }
        break;
      }
      case "dynTest": {
        checkExpr(e.value);
        expectType(e.value, { kind: "dyn" }, "dynTest operand");
        if (e.type.kind !== "bool") err("dynTest must be bool", e.loc);
        break;
      }
      case "dynKeyGet": {
        checkExpr(e.value);
        checkExpr(e.key);
        expectType(e.value, { kind: "dyn" }, "dynKeyGet operand");
        if (e.key.type.kind !== "string") err(`dynKeyGet key is ${e.key.type.kind}, not string`, e.loc);
        if (e.type.kind !== "dyn") err("dynKeyGet must be dyn", e.loc);
        break;
      }
      case "dynHasKey": {
        checkExpr(e.value);
        expectType(e.value, { kind: "dyn" }, "dynHasKey operand");
        if (e.type.kind !== "bool") err("dynHasKey must be bool", e.loc);
        break;
      }
      case "dynScalarEq": {
        checkExpr(e.left);
        checkExpr(e.right);
        const dynSide = e.left.type.kind === "dyn" ? e.left : e.right;
        const scalarSide = dynSide === e.left ? e.right : e.left;
        if (dynSide.type.kind !== "dyn") err("dynScalarEq needs a dyn side", e.loc);
        if (!["f64", "string", "bool", "dyn"].includes(scalarSide.type.kind)) {
          err(`dynScalarEq scalar side is ${scalarSide.type.kind}`, e.loc);
        }
        if (e.type.kind !== "bool") err("dynScalarEq must be bool", e.loc);
        break;
      }
      case "caughtTest": {
        checkExpr(e.value);
        expectType(e.value, { kind: "caught" }, "caughtTest operand");
        if (e.type.kind !== "bool") err("caughtTest must be bool", e.loc);
        if (e.test === "instanceof") {
          if (!e.className) err("caughtTest instanceof without a class", e.loc);
          else if (!hierarchy.has(e.className)) {
            err(`caughtTest instanceof against non-hierarchy class "${e.className}"`, e.loc);
          }
        } else if (e.className !== undefined) {
          err(`caughtTest ${e.test} with a class name`, e.loc);
        }
        break;
      }
      case "caughtCheck": {
        checkExpr(e.value);
        expectType(e.value, { kind: "caught" }, "caughtCheck operand");
        if (!hierarchy.has(e.className)) {
          err(`caughtCheck against non-hierarchy class "${e.className}"`, e.loc);
        }
        if (e.type.kind !== "object" || e.type.className !== e.className) {
          err("caughtCheck type must be the checked class's object type", e.loc);
        }
        break;
      }
      case "caughtToDyn": {
        // The caught snapshot converting to a dyn value (an unknown
        // slot): operand caught, result dyn — the runtime dispatch handles
        // every payload kind, so nothing else constrains it.
        checkExpr(e.value);
        expectType(e.value, { kind: "caught" }, "caughtToDyn operand");
        if (e.type.kind !== "dyn") err(`caughtToDyn must be dyn-typed, got ${e.type.kind}`, e.loc);
        break;
      }
      case "caughtNarrow": {
        checkExpr(e.value);
        expectType(e.value, { kind: "caught" }, "caughtNarrow operand");
        const t = e.type;
        const ok =
          t.kind === "f64" || t.kind === "bool" || t.kind === "string" ||
          (t.kind === "object" && hierarchy.has(t.className));
        if (!ok) {
          err(`caughtNarrow to ${t.kind === "object" ? `non-hierarchy class "${t.className}"` : t.kind}`, e.loc);
        }
        break;
      }
      case "unionNarrow": {
        checkExpr(e.value);
        const def = unions.get(e.unionId);
        if (!def) {
          err(`unionNarrow of undeclared union "${e.unionId}"`, e.loc);
          break;
        }
        expectType(e.value, { kind: "union", unionId: e.unionId }, "unionNarrow operand");
        const arm = def.arms[e.tag];
        if (!Number.isInteger(e.tag) || !arm) {
          err(`unionNarrow tag ${e.tag} out of range for union ${e.unionId}`, e.loc);
        } else if (!typeEquals(e.type, arm) && !(isBlobArm(arm) && e.type.kind === "dyn")) {
          // (The Blob arm holds a dyn value: extracted, it is DYN again.)
          err(`unionNarrow type ${e.type.kind} != arm ${e.tag} of ${e.unionId}`, e.loc);
        } else if (isUnitType(arm)) {
          // A unit arm has no payload: narrowing to it produces no value,
          // so the frontend never emits this (it leaves the union-typed
          // expression alone in unit-narrowed branches).
          err(`unionNarrow to unit arm ${e.tag} of ${e.unionId}`, e.loc);
        }
        break;
      }
      case "unionDisc": {
        checkExpr(e.value);
        const def = unions.get(e.unionId);
        if (!def) {
          err(`unionDisc of undeclared union "${e.unionId}"`, e.loc);
          break;
        }
        expectType(e.value, { kind: "union", unionId: e.unionId }, "unionDisc receiver");
        // Any representable field type reads through the tag switch (the
        // emitter retains ref results uniformly); units/void can never be
        // record/class field types and have no C value form.
        if (e.type.kind === "void" || e.type.kind === "undefinedT" || e.type.kind === "nullT") {
          err(`unionDisc of valueless type ${e.type.kind}`, e.loc);
        }
        def.arms.forEach((arm, i) => {
          const fieldType =
            arm.kind === "record"
              ? records.get(arm.shapeId)?.fields.find((f) => f.name === e.field)?.type
              : arm.kind === "object"
                ? classes.get(arm.className)?.fields.find((f) => f.name === e.field)?.type
                : undefined;
          if (!fieldType) {
            err(`unionDisc: arm ${i} of ${e.unionId} has no field "${e.field}"`, e.loc);
          } else if (!typeEquals(fieldType, e.type)) {
            err(`unionDisc: arm ${i} field "${e.field}" is ${fieldType.kind}, not ${e.type.kind}`, e.loc);
          }
        });
        break;
      }
      case "unionKeyGet": {
        checkExpr(e.value);
        checkExpr(e.key);
        const def = unions.get(e.unionId);
        if (!def) {
          err(`unionKeyGet of undeclared union "${e.unionId}"`, e.loc);
          break;
        }
        expectType(e.value, { kind: "union", unionId: e.unionId }, "unionKeyGet receiver");
        if (e.key.type.kind !== "string" && e.key.type.kind !== "f64") {
          err(`unionKeyGet key is ${e.key.type.kind}, not string/number`, e.loc);
        }
        if (e.type.kind === "void" || e.type.kind === "undefinedT" || e.type.kind === "nullT") {
          err(`unionKeyGet of valueless type ${e.type.kind}`, e.loc);
        }
        // Per-arm answerability: the frontend joined the answers into
        // e.type — every arm must surface as it (equal or one of its arms),
        // unit arms need the undefined arm, and non-record/non-array/
        // non-unit arms have no keyed read at all. Number keys read ARRAY
        // arms; string keys read RECORD arms.
        const resultUnion = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
        const surfaces = (t: IrType): boolean =>
          typeEquals(t, e.type) || !!resultUnion?.arms.some((a) => typeEquals(a, t));
        def.arms.forEach((arm, i) => {
          if (arm.kind === "undefinedT" || arm.kind === "nullT") {
            if (!resultUnion?.arms.some((a) => a.kind === "undefinedT")) {
              err(`unionKeyGet: unit arm ${i} of ${e.unionId} needs an undefined arm in the result`, e.loc);
            }
            return;
          }
          if (e.key.type.kind === "f64") {
            if (arm.kind !== "array") {
              err(`unionKeyGet: number-keyed arm ${i} of ${e.unionId} is ${arm.kind}, not an array`, e.loc);
            } else if (!surfaces(arm.elem)) {
              err(`unionKeyGet: arm ${i} element ${arm.elem.kind} cannot surface as the result`, e.loc);
            }
            return;
          }
          if (arm.kind !== "record") {
            err(`unionKeyGet: arm ${i} of ${e.unionId} is ${arm.kind}, not a record`, e.loc);
            return;
          }
          const shape = records.get(arm.shapeId);
          if (!shape) {
            err(`unionKeyGet: arm ${i} of unknown shape ${arm.shapeId}`, e.loc);
            return;
          }
          const literal = e.key.kind === "strLit" ? e.key.value : null;
          const declared = literal !== null ? shape.fields.find((f) => f.name === literal)?.type : undefined;
          if (declared) {
            if (!surfaces(declared)) {
              err(`unionKeyGet: arm ${i} field "${literal}" of type ${declared.kind} cannot surface as the result`, e.loc);
            }
            return;
          }
          if (!shape.indexValue && !(literal === null && shape.fields.length > 0)) {
            err(`unionKeyGet: arm ${i} of ${e.unionId} has no answer for the key`, e.loc);
          }
        });
        break;
      }
      case "unionIsTag": {
        checkExpr(e.value);
        const def = unions.get(e.unionId);
        if (!def) {
          err(`unionIsTag of undeclared union "${e.unionId}"`, e.loc);
          break;
        }
        expectType(e.value, { kind: "union", unionId: e.unionId }, "unionIsTag operand");
        if (!Number.isInteger(e.tag) || !def.arms[e.tag]) {
          err(`unionIsTag tag ${e.tag} out of range for union ${e.unionId}`, e.loc);
        }
        if (e.type.kind !== "bool") err("unionIsTag must be bool", e.loc);
        break;
      }
      case "intrinsic":
        if (e.name === "module.pending") {
          if (e.args.length !== 1) err("module.pending takes exactly one argument", e.loc);
          for (const a of e.args) {
            checkExpr(a);
            if (a.type.kind !== "promise" || a.type.inner.kind !== "void") {
              err(`${typeKey(a.type)} argument to module.pending (needs promise<void>)`, a.loc);
            }
          }
          if (e.type.kind !== "bool") err("module.pending must be bool", e.loc);
          break;
        }
        if (e.name === "module.await") {
          if (e.args.length !== 1) err("module.await takes exactly one argument", e.loc);
          for (const a of e.args) {
            checkExpr(a);
            if (a.type.kind !== "promise" || a.type.inner.kind !== "void") {
              err(`${typeKey(a.type)} argument to module.await (needs promise<void>)`, a.loc);
            }
          }
          if (e.type.kind !== "void") err("module.await must be void", e.loc);
          break;
        }
        if (e.name === "promise.all") {
          // ONE argument: an array of promises whose inner type is the
          // result's array element (or void, collapsing to promise<void>).
          // The exact-inner-type rule is the frontend's fence; the coarse
          // shape keeps hand-written IR honest.
          if (e.args.length !== 1) err("promise.all takes exactly one argument", e.loc);
          for (const a of e.args) {
            checkExpr(a);
            if (a.type.kind !== "array" || a.type.elem.kind !== "promise") {
              err(`${a.type.kind} argument to promise.all (needs an array of promises)`, a.loc);
            }
          }
          if (e.type.kind !== "promise") err("promise.all must be promise-typed", e.loc);
          else if (e.type.inner.kind !== "array" && e.type.inner.kind !== "void") {
            err("promise.all result must be a promise of an array (or void)", e.loc);
          }
          break;
        }
        if (e.name === "promise.reject") {
          // ONE argument: the %Error-rooted reason object (the rejection
          // payload shares the thrown-Error representation — the
          // frontend's fence pins the hierarchy; the coarse object shape
          // keeps hand-written IR honest) or a checked-dynamic reason
          // (the thrown-dyn representation — identity flows to catch and
          // unhandledRejection observers). The result is the
          // context-named promise.
          if (e.args.length !== 1) err("promise.reject takes exactly one argument", e.loc);
          for (const a of e.args) {
            checkExpr(a);
            if (a.type.kind !== "object" && a.type.kind !== "dyn") {
              err(`${a.type.kind} argument to promise.reject (needs an Error object or a dyn reason)`, a.loc);
            }
          }
          if (e.type.kind !== "promise") err("promise.reject must be promise-typed", e.loc);
          break;
        }
        if (e.name === "promise.resolve") {
          // Zero args (Promise<void>) or one plain value of the result's
          // inner type — promise arguments never reach the intrinsic
          // (the frontend returns them as-is).
          if (e.args.length > 1) err("promise.resolve takes at most one argument", e.loc);
          for (const a of e.args) {
            checkExpr(a);
            if (a.type.kind === "promise") {
              err("promise argument to promise.resolve (identity belongs in the frontend)", a.loc);
            }
          }
          if (e.type.kind !== "promise") err("promise.resolve must be promise-typed", e.loc);
          else if (e.args.length === 0 && e.type.inner.kind !== "void") {
            err("zero-argument promise.resolve must be promise<void>", e.loc);
          } else if (e.args.length === 1 && !typeEquals(e.args[0]!.type, e.type.inner)) {
            err("promise.resolve argument must be the result's inner type", e.loc);
          }
          break;
        }
        if (e.name === "promise.settled") {
          // promise.resolve's sibling for a value computed by a libCall
          // that reports failure through the PENDING EXCEPTION CELL
          // instead of throwing (the scr_fsp_* convention). Same shape
          // rules; the difference is entirely in emission, which uses
          // scr_promise_settled_* so a pending cell becomes the
          // REJECTION rather than being carried past.
          if (e.args.length !== 1) err("promise.settled takes exactly one argument", e.loc);
          for (const a of e.args) {
            checkExpr(a);
            if (a.type.kind === "promise") {
              err("promise argument to promise.settled", a.loc);
            }
          }
          if (e.type.kind !== "promise") err("promise.settled must be promise-typed", e.loc);
          else if (e.args.length === 1 && !typeEquals(e.args[0]!.type, e.type.inner)) {
            err("promise.settled argument must be the result's inner type", e.loc);
          }
          break;
        }
        if (e.name === "promise.race") {
          // Entries are promises; the result is the combined promise. The
          // per-entry inner-type compatibility (equal to the result inner,
          // one of its union arms, or a sub-union of it) is the frontend's
          // fence; here the coarse shape keeps hand-written IR honest.
          if (e.args.length === 0) err("promise.race with no entries", e.loc);
          for (const a of e.args) {
            checkExpr(a);
            if (a.type.kind !== "promise") {
              err(`${a.type.kind} entry in promise.race`, a.loc);
            }
          }
          if (e.type.kind !== "promise") err("promise.race must be promise-typed", e.loc);
          break;
        }
        for (const a of e.args) {
          checkExpr(a);
          // Arrays/functions/records/unions stay out of console.log (and
          // its stderr twin console.error) by design (the ambient signature
          // accepts number|string|boolean; a union of those satisfies it,
          // so the frontend rejects union args explicitly) — inspect
          // formatting is unimplemented, so the backend must never see one.
          if (a.type.kind !== "f64" && a.type.kind !== "string" && a.type.kind !== "bool") {
            err(`${a.type.kind} argument to ${e.name}`, a.loc);
          }
        }
        if (e.type.kind !== "void") err(`${e.name} must be void`, e.loc);
        break;
      case "libCall": {
        const sig = LIB_FN_SIGS[e.fn];
        if (!sig) {
          err(`libCall of unknown library function "${e.fn as string}"`, e.loc);
          break;
        }
        // emitter.emit is variadic: (recv, name) plus the event's tuple.
        // The stream constructors (trailing option callbacks), write/end
        // (the optional chunk/cb tail), and unpipe (the optional
        // destination) admit a longer list the same way.
        const variadic =
          e.fn === "emitter.emit" ||
          e.fn === "dyn.sinkIs" || e.fn === "dyn.sinkCall" ||
          e.fn === "readable.new" || e.fn === "writable.new" ||
          e.fn === "duplex.new" || e.fn === "transform.new" ||
          e.fn === "passthrough.new" ||
          e.fn === "readable.init" || e.fn === "writable.init" ||
          e.fn === "duplex.init" || e.fn === "transform.init" ||
          e.fn === "passthrough.init" ||
          e.fn === "readable.initDyn" || e.fn === "writable.initDyn" ||
          e.fn === "duplex.initDyn" || e.fn === "transform.initDyn" ||
          e.fn === "passthrough.initDyn" ||
          e.fn === "stream.pipeline" || e.fn === "stream.pipelineDyn" ||
          e.fn === "sp.pipeline" ||
          e.fn === "writable.write" ||
          e.fn === "writable.writeStr" || e.fn === "writable.writeU" ||
          e.fn === "writable.end" ||
          e.fn === "readable.unpipe" ||
          e.fn === "fn.text" || e.fn === "fn.unbind" || e.fn === "cr.door";
        if (variadic
          ? e.args.length < sig.argTypes.length
          : e.args.length !== sig.argTypes.length) {
          err(`libCall ${e.fn}: ${e.args.length} args, expected ${sig.argTypes.length}`, e.loc);
        }
        e.args.forEach((a, i) => {
          checkExpr(a);
          const want = sig.argTypes[i];
          if (want) expectType(a, want, `libCall ${e.fn} arg ${i}`);
        });
        if (e.fn === "cr.door") {
          const t = e.args[0]?.type;
          if (e.args.length !== 1 || t?.kind !== "func" || e.type.kind !== "func" || typeKey(t) !== typeKey(e.type)) {
            err(`libCall cr.door: expected one function value answered at its own type, got ${t?.kind}`, e.loc);
          }
          break;
        }
        if (e.fn === "fn.unbind") {
          const t = e.args[0]?.type;
          if (e.args.length !== 1 || t?.kind !== "func" || e.type.kind !== "func" || typeKey(t) !== typeKey(e.type)) {
            err(`libCall fn.unbind: expected one function value answered at its own type, got ${t?.kind}`, e.loc);
          }
          break;
        }
        if (e.fn === "fn.text" && e.args[0]?.type.kind !== "func") {
          err(`libCall fn.text: expected a function value, got ${e.args[0]?.type.kind}`, e.loc);
        }
        if (e.fn === "text.decodeState" || e.fn === "text.decodeFresh") {
          const ta = e.args[e.fn === "text.decodeState" ? 1 : 2]?.type;
          if (ta?.kind !== "bytes") err(`libCall ${e.fn}: expected a bytes value, got ${ta?.kind}`, e.loc);
        }
        if (e.fn === "text.decodeView") {
          // Any typed array or ArrayBuffer (the element kind is free; the byte image is its own).
          const ta = e.args[1]?.type;
          if (ta?.kind !== "bytes") err(`libCall text.decodeView: expected a bytes value, got ${ta?.kind}`, e.loc);
        }
        if (e.fn === "crypto.timingSafeEqual") {
          // Two bytes values of any element width (the table says null so
          // the widths are free; the KIND is pinned here).
          const [ta, tb] = [e.args[0]?.type, e.args[1]?.type];
          if (ta?.kind !== "bytes" || tb?.kind !== "bytes") {
            err(`libCall crypto.timingSafeEqual: expected two bytes values, got ${ta?.kind} and ${tb?.kind}`, e.loc);
          }
          break;
        }
        if (e.fn === "crypto.getRandomValues") {
          // The answer is the argument itself (Node's identity), so its type is the argument's type.
          const t = e.args[0]?.type;
          if (t?.kind !== "bytes" || e.type.kind !== "bytes" || e.type.elem !== t.elem) {
            err(`libCall crypto.getRandomValues: expected one bytes value answered at its own type, got ${t?.kind}`, e.loc);
          }
          break;
        }
        if (e.fn === "string.fromCharCode") {
          // One packed f64[] or one bytes value (the spread form).
          const t = e.args[0]?.type;
          const ok =
            t && ((t.kind === "array" && t.elem.kind === "f64") || t.kind === "bytes");
          if (!ok) {
            err(`libCall string.fromCharCode arg 0: expected number[] or bytes, got ${t?.kind}`, e.loc);
          }
          break;
        }
        if (e.fn === "promise.adaptHas" || e.fn === "promise.adaptGet" || e.fn === "promise.adaptPut") {
          // Source in, adapted out, both promises. The VOID in the table
          // is the program-dependent sentinel (process.envGet's
          // precedent) -- the shapes are pinned here instead.
          if (e.args[0]?.type.kind !== "promise") {
            err(`libCall ${e.fn} arg 0: expected a promise, got ${e.args[0]?.type.kind}`, e.loc);
          }
          if (e.fn === "promise.adaptPut" && e.args[2]?.type.kind !== "promise") {
            err(`libCall ${e.fn} arg 2: expected a promise, got ${e.args[2]?.type.kind}`, e.loc);
          }
          if (e.fn !== "promise.adaptHas" && e.type.kind !== "promise") {
            err(`libCall ${e.fn} must return a promise`, e.loc);
          }
          break;
        }
        if (e.fn === "promise.claim" || e.fn === "promise.asDyn" || e.fn === "promise.asTyped") {
          if (e.args[0]?.type.kind !== "promise") err(`libCall promise.claim arg 0: expected a promise, got ${e.args[0]?.type.kind}`, e.loc);
          if (e.args[2]?.type.kind !== "func") err(`libCall promise.claim arg 2: expected a function value, got ${e.args[2]?.type.kind}`, e.loc);
          if (e.type.kind !== "promise") err(`libCall promise.claim must return a promise`, e.loc);
          break;
        }
        if (e.fn === "promise.payloadStr" || e.fn === "promise.payloadRef") {
          if (e.args[0]?.type.kind !== "promise") err(`libCall ${e.fn} arg 0: expected a promise, got ${e.args[0]?.type.kind}`, e.loc);
          break;
        }
        if (e.fn === "process.envGet") {
          // Result is the module's interned `string | undefined` union.
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms[0]!.kind === "string" &&
            def.arms[1]!.kind === "undefinedT";
          if (!ok) {
            err(`libCall process.envGet must return the 'string | undefined' union`, e.loc);
          }
          break;
        }
        if (e.fn === "process.columns") {
          // Result is the module's interned `number | undefined` union.
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms[0]!.kind === "f64" &&
            def.arms[1]!.kind === "undefinedT";
          if (!ok) {
            err(`libCall process.columns must return the 'number | undefined' union`, e.loc);
          }
          break;
        }
        if (e.fn === "http.createServer" || e.fn === "http2.createServerReq") {
          // The request handler: void, at most (req, res) in order.
          const cbT = e.args[0]?.type;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= 2;
          if (ok && cbT?.kind === "func") {
            const [p0, p1] = cbT.params;
            if (p0 !== undefined && p0.kind !== "httpReq") ok = false;
            if (p1 !== undefined && p1.kind !== "httpRes") ok = false;
          }
          if (!ok) {
            err(`libCall ${e.fn} handler shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "http.serverOnRequest") {
          // The 'request' listener: the same shape as http.createServer's
          // handler — void, at most (req, res) in order.
          const cbT = e.args[1]?.type;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= 2;
          if (ok && cbT?.kind === "func") {
            const [p0, p1] = cbT.params;
            if (p0 !== undefined && p0.kind !== "httpReq") ok = false;
            if (p1 !== undefined && p1.kind !== "httpRes") ok = false;
          }
          if (!ok) {
            err(`libCall http.serverOnRequest handler shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "http2.serverOnSessionError") {
          const cbT = e.args[1]?.type;
          if (cbT?.kind !== "func" || cbT.ret.kind !== "void") {
            err(`libCall http2.serverOnSessionError callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "http.reqOnData") {
          const cbT = e.args[1]?.type;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= 1;
          if (ok && cbT?.kind === "func" && cbT.params.length === 1) {
            const p = cbT.params[0]!;
            // dyn = the checked-dynamic listener's adapter (the chunk
            // boxes Buffer-flavored in the runtime data thunk).
            ok = (p.kind === "bytes" && p.elem === "u8") || p.kind === "dyn";
          }
          if (!ok) {
            err(`libCall http.reqOnData callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "http.reqStatusCode") {
          // Result is the module's interned `number | undefined` union.
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms[0]!.kind === "f64" &&
            def.arms[1]!.kind === "undefinedT";
          if (!ok) {
            err(`libCall http.reqStatusCode must return the 'number | undefined' union`, e.loc);
          }
          break;
        }
        if (e.fn === "net.sockRemoteAddress") {
          // Result is the interned `string | undefined` union (envGet's).
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms[0]!.kind === "string" &&
            def.arms[1]!.kind === "undefinedT";
          if (!ok) {
            err(`libCall net.sockRemoteAddress must return the 'string | undefined' union`, e.loc);
          }
          break;
        }
        if (e.fn === "net.sockEncrypted") {
          // Result is the interned `boolean | undefined` union.
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms[0]!.kind === "bool" &&
            def.arms[1]!.kind === "undefinedT";
          if (!ok) {
            err(`libCall net.sockEncrypted must return the 'boolean | undefined' union`, e.loc);
          }
          break;
        }
        if (e.fn === "tls.sockGetSession") {
          // Result is the interned `Buffer | undefined` union (Node's
          // getSession: the serialized session, or undefined).
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms.some((a) => a.kind === "bytes" && a.elem === "u8") &&
            def.arms.some((a) => a.kind === "undefinedT");
          if (!ok) {
            err(`libCall tls.sockGetSession must return the 'Buffer | undefined' union`, e.loc);
          }
          break;
        }
        if (e.fn === "tls.sockAuthError") {
          // Result is the interned `string | null` union (Node's
          // authorizationError: the verify-failure code string, or null).
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms[0]!.kind === "string" &&
            def.arms[1]!.kind === "nullT";
          if (!ok) {
            err(`libCall tls.sockAuthError must return the 'string | null' union`, e.loc);
          }
          break;
        }
        if (e.fn === "http.requestCb" || e.fn === "https.requestCb" ||
            e.fn === "http.requestUrlCb" || e.fn === "http.clientOnResponse" ||
            e.fn === "http.requestAgentCb" || e.fn === "https.requestAgentCb" ||
            e.fn === "https.requestUrlCb" || e.fn === "http.requestOptsCb" || e.fn === "https.requestOptsCb" ||
            e.fn === "http.requestUrlOptsCb" || e.fn === "https.requestUrlOptsCb" ||
            e.fn === "http.requestUrlAgentCb" || e.fn === "https.requestUrlAgentCb") {
          // The response listener: void, no params or exactly (res: httpReq).
          const cbT = e.args[
            e.fn === "http.requestCb" ? 7
            : e.fn === "https.requestCb" ? 9
            : e.fn === "http.requestUrlCb" || e.fn === "https.requestUrlCb" ? 3
            : e.fn === "http.requestOptsCb" || e.fn === "https.requestOptsCb" ? 3
            : e.fn === "http.requestUrlOptsCb" ? 5
            : e.fn === "https.requestUrlOptsCb" ? 7
            : e.fn === "http.requestUrlAgentCb" ? 6
            : e.fn === "https.requestUrlAgentCb" ? 8
            : e.fn === "http.requestAgentCb" ? 8
            : e.fn === "https.requestAgentCb" ? 10
            : 1]?.type;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= 1;
          if (ok && cbT?.kind === "func" && cbT.params.length === 1) {
            ok = cbT.params[0]!.kind === "httpReq";
          }
          if (!ok) {
            err(`libCall ${e.fn} callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "http.reqOnError" || e.fn === "http.clientOnError") {
          // The error listener: void, no params or exactly (err: %Error).
          const cbT = e.args[1]?.type;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= 1;
          if (ok && cbT?.kind === "func" && cbT.params.length === 1) {
            const p = cbT.params[0]!;
            ok = p.kind === "object" && p.className === "%Error";
          }
          if (!ok) {
            err(`libCall ${e.fn} callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "net.sockRead") {
          // Result is the interned `Buffer | null` union.
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms.some((a) => a.kind === "bytes" && a.elem === "u8") &&
            def.arms.some((a) => a.kind === "nullT");
          if (!ok) {
            err(`libCall net.sockRead must return the 'Buffer | null' union`, e.loc);
          }
          break;
        }
        if (e.fn === "http.serverOnUpgrade" || e.fn === "http.clientOnUpgrade" ||
            e.fn === "http.serverOnConnect") {
          // (req, socket, head) or any shorter prefix, void return. The
          // 'connect' registration additionally admits a socket slot
          // that is a UNION carrying a netSocket arm (the h2 compat
          // listener — the emitted adapter wraps the socket there).
          const cbT = e.args[1]?.type;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= 3;
          if (ok && cbT?.kind === "func") {
            const [p0, p1, p2] = cbT.params;
            if (p0 !== undefined && p0.kind !== "httpReq") ok = false;
            if (p1 !== undefined && p1.kind !== "netSocket") {
              if (e.fn === "http.serverOnConnect" && p1?.kind === "union") {
                const def = unions.get(p1.unionId);
                if (!def || !def.arms.some((a) => a.kind === "netSocket")) ok = false;
              } else {
                ok = false;
              }
            }
            if (p2 !== undefined && !(p2.kind === "bytes" && p2.elem === "u8")) ok = false;
          }
          if (!ok) {
            err(`libCall ${e.fn} callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "net.listenOptsCb") {
          const t = e.args[4]?.type;
          const funcOk = (x: IrType | undefined): boolean =>
            x?.kind === "func" && x.params.length === 0 && x.ret.kind === "void";
          let ok = funcOk(t);
          if (!ok && t?.kind === "union") {
            const def = unions.get(t.unionId);
            ok = !!def && def.arms.length === 2 && def.arms.some((a) => funcOk(a)) &&
              def.arms.some((a) => a.kind === "undefinedT");
          }
          if (!ok) {
            err(`libCall net.listenOptsCb callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "net.connectLookup") {
          // The caller's resolver: (hostname: string, options: unknown,
          // callback: (err: <union>, addresses: <record[]>) => void) =>
          // void — the emitter synthesizes the answer thunk from these
          // types, so the structure must hold.
          const t = e.args[2]?.type;
          let ok =
            t?.kind === "func" && t.ret.kind === "void" && t.params.length === 3 &&
            t.params[0]!.kind === "string" && t.params[1]!.kind === "dyn";
          if (ok && t?.kind === "func") {
            const cbT = t.params[2]!;
            ok = cbT.kind === "func" && cbT.ret.kind === "void" && cbT.params.length === 2 &&
              cbT.params[0]!.kind === "union" &&
              cbT.params[1]!.kind === "array" && cbT.params[1]!.elem.kind === "record";
          }
          if (!ok) {
            err(`libCall net.connectLookup resolver shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "http.requestConn" || e.fn === "http.requestConnCb") {
          const dialT = e.args[0]?.type;
          if (!(dialT?.kind === "func" && dialT.params.length === 0 && dialT.ret.kind === "netSocket")) {
            err(`libCall ${e.fn} dialer shape (frontend must fence)`, e.loc);
            break;
          }
          if (e.fn === "http.requestConnCb") {
            const cbT = e.args[6]?.type;
            const ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= 1 &&
              (cbT.params[0] === undefined || cbT.params[0].kind === "httpReq");
            if (!ok) err(`libCall ${e.fn} callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "http.reqStatusMessage") {
          // Result is the interned `string | undefined` union (reqHeader's).
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms.some((a) => a.kind === "string") &&
            def.arms.some((a) => a.kind === "undefinedT");
          if (!ok) {
            err(`libCall http.reqStatusMessage must return the 'string | undefined' union`, e.loc);
          }
          break;
        }
        if (e.fn === "http.reqHeader" || e.fn === "http.resGetHeader") {
          // Result is the interned `string | undefined` union (envGet's).
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms[0]!.kind === "string" &&
            def.arms[1]!.kind === "undefinedT";
          if (!ok) {
            err(`libCall ${e.fn} must return the 'string | undefined' union`, e.loc);
          }
          break;
        }
        if (e.fn === "net.createServerCb" || e.fn === "net.serverOnConnection" ||
            e.fn === "net.serverOnSecureConnection" || e.fn === "http.clientOnSocket" ||
            e.fn === "net.sockOnData" || e.fn === "net.serverOnError" ||
            e.fn === "net.sockOnError" || e.fn === "net.sockOnClose") {
          // The program-dependent listener shapes: a void closure with no
          // params, or exactly the one supported parameter per event
          // (socket handle / data chunk bytes / error %Error / the socket
          // 'close' hadError flag). The callback slot is arg 0 for
          // createServerCb, arg 1 otherwise.
          const cbT = e.args[e.fn === "net.createServerCb" ? 0 : 1]?.type;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= 1;
          if (ok && cbT?.kind === "func" && cbT.params.length === 1) {
            const p = cbT.params[0]!;
            if (e.fn === "net.sockOnData") ok = (p.kind === "bytes" && p.elem === "u8") || p.kind === "dyn";
            else if (e.fn === "net.serverOnError" || e.fn === "net.sockOnError") {
              ok = p.kind === "object" && p.className === "%Error";
            } else if (e.fn === "net.sockOnClose") ok = p.kind === "dyn";
            else ok = p.kind === "netSocket";
          }
          if (!ok) {
            err(`libCall ${e.fn} callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "http2.createSecureServerSni") {
          // The SNI callback: (servername: string, cb: (err, ctx?) => void)
          // => void — as a bare func, or the `| undefined` union from the
          // conditional-spread spelling (exactly two arms: the func and
          // undefined). The cb's own params are program-interned unions
          // (Error|null, SecureContext|undefined) whose arms the emitted
          // answer thunk decodes; here the structural func shape is what
          // the validator can pin.
          const sniOk = (t: IrType | undefined): boolean =>
            t?.kind === "func" && t.ret.kind === "void" && t.params.length === 2 &&
            t.params[0]!.kind === "string" && t.params[1]!.kind === "func";
          const argT = e.args[2]?.type;
          let ok = sniOk(argT);
          if (!ok && argT?.kind === "union") {
            const def = unions.get(argT.unionId);
            ok = def !== undefined && def.arms.length === 2 &&
              def.arms.some((a) => a.kind === "undefinedT") &&
              def.arms.some((a) => sniOk(a));
          }
          if (!ok) {
            err(`libCall ${e.fn} SNI callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "wrtc.dcOnMessage") {
          // The data-channel message listener: a void closure with no
          // params, or exactly one bytes<u8> payload. The DOM MessageEvent
          // object has no representation (its `data` is `any` in zapo's
          // real @types/node), so the payload form is what is served and
          // the frontend refuses the event form BY NAME.
          const cbT = e.args[1]?.type;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= 1;
          if (ok && cbT?.kind === "func" && cbT.params.length === 1) {
            const p = cbT.params[0]!;
            ok = p.kind === "bytes" && p.elem === "u8";
          }
          if (!ok) {
            err(`libCall ${e.fn} callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "dgram.onMessage" || e.fn === "dgram.onError") {
          // The dgram listener shapes: a void closure with no params, or
          // the per-event parameter shapes — message takes (msg: bytes<u8>
          // [, rinfo: record]), error the one %Error param.
          const cbT = e.args[1]?.type;
          const maxParams = e.fn === "dgram.onMessage" ? 2 : 1;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= maxParams;
          if (ok && cbT?.kind === "func" && cbT.params.length >= 1) {
            if (e.fn === "dgram.onMessage") {
              const p0 = cbT.params[0]!;
              ok = p0.kind === "bytes" && p0.elem === "u8";
              const p1 = cbT.params[1];
              if (ok && p1 !== undefined) ok = p1.kind === "record";
            } else {
              const p = cbT.params[0]!;
              ok = p.kind === "object" && p.className === "%Error";
            }
          }
          if (!ok) {
            err(`libCall ${e.fn} callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "fs.statCb") {
          // The callback: void, at most (err: Error | null, stats: Stats).
          const cbT = e.args[1]?.type;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= 2;
          if (ok && cbT?.kind === "func" && cbT.params.length >= 1) {
            const p0 = cbT.params[0]!;
            const def = p0.kind === "union" ? unions.get(p0.unionId) : undefined;
            ok =
              def !== undefined &&
              def.arms.length === 2 &&
              def.arms.some((a) => a.kind === "nullT") &&
              def.arms.some((a) => a.kind === "object" && a.className === "%Error");
            // The stats argument is the Stats | undefined union (undefined
            // on a failure): stats and undefinedT arms, nothing else.
            const p1 = cbT.params[1];
            const d1 = p1?.kind === "union" ? unions.get(p1.unionId) : undefined;
            if (ok && p1 !== undefined) {
              ok =
                d1 !== undefined &&
                d1.arms.length === 2 &&
                d1.arms.some((a) => a.kind === "stats") &&
                d1.arms.some((a) => a.kind === "undefinedT");
            }
          }
          if (!ok) {
            err(`libCall fs.statCb callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "dns.lookup") {
          // The callback: void, at most (err: Error | null, address:
          // string, family: number).
          const cbT = e.args[2]?.type;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= 3;
          if (ok && cbT?.kind === "func" && cbT.params.length >= 1) {
            const p0 = cbT.params[0]!;
            const def = p0.kind === "union" ? unions.get(p0.unionId) : undefined;
            ok =
              def !== undefined &&
              def.arms.length === 2 &&
              def.arms.some((a) => a.kind === "nullT") &&
              def.arms.some((a) => a.kind === "object" && a.className === "%Error");
            // The address and family slots are the per-path answer unions
            // (lower-dgram.ts: string | null | undefined, number | undefined).
            const armKinds = (t: IrType | undefined): string[] | null => {
              if (t?.kind !== "union") return null;
              const d = unions.get(t.unionId);
              return d ? d.arms.map((a) => a.kind).sort() : null;
            };
            const p1 = cbT.params[1];
            if (ok && p1 !== undefined) ok = armKinds(p1)?.join(",") === ["nullT", "string", "undefinedT"].join(",");
            const p2 = cbT.params[2];
            if (ok && p2 !== undefined) ok = armKinds(p2)?.join(",") === ["f64", "undefinedT"].join(",");
          }
          if (!ok) {
            err(`libCall dns.lookup callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "net.serverAddress") {
          // Result is the {address, family, port} record (dgram.address's
          // check, another receiver).
          const shape = e.type.kind === "record" ? records.get(e.type.shapeId) : undefined;
          const ok =
            shape !== undefined &&
            shape.fields.length === 3 &&
            shape.fields[0]!.name === "address" && shape.fields[0]!.type.kind === "string" &&
            shape.fields[1]!.name === "family" && shape.fields[1]!.type.kind === "string" &&
            shape.fields[2]!.name === "port" && shape.fields[2]!.type.kind === "f64";
          if (!ok) {
            err(`libCall net.serverAddress must return the {address, family, port} record`, e.loc);
          }
          break;
        }
        if (e.fn === "dgram.address") {
          // Result is the {address, family, port} record.
          const shape = e.type.kind === "record" ? records.get(e.type.shapeId) : undefined;
          const ok =
            shape !== undefined &&
            shape.fields.length === 3 &&
            shape.fields[0]!.name === "address" && shape.fields[0]!.type.kind === "string" &&
            shape.fields[1]!.name === "family" && shape.fields[1]!.type.kind === "string" &&
            shape.fields[2]!.name === "port" && shape.fields[2]!.type.kind === "f64";
          if (!ok) {
            err(`libCall dgram.address must return the {address, family, port} record`, e.loc);
          }
          break;
        }
        if (e.fn === "fs.readdirTypesSync") {
          // Result: the interned Dirent record array — {%dtype: f64,
          // name: string, parentPath: string} rows (canonical field
          // order; the structure lowerFsReaddirTypesCall pinned).
          const shape =
            e.type.kind === "array" && e.type.elem.kind === "record"
              ? records.get(e.type.elem.shapeId)
              : undefined;
          const ok =
            shape !== undefined &&
            !shape.tuple &&
            shape.indexValue === undefined &&
            shape.fields.length === 3 &&
            shape.fields[0]!.name === "%dtype" && shape.fields[0]!.type.kind === "f64" &&
            shape.fields[1]!.name === "name" && shape.fields[1]!.type.kind === "string" &&
            shape.fields[2]!.name === "parentPath" && shape.fields[2]!.type.kind === "string";
          if (!ok) {
            err(`libCall fs.readdirTypesSync must return the Dirent record array`, e.loc);
          }
          break;
        }
        if (e.fn === "os.networkInterfaces") {
          // Result: a pure index-signature record whose value is
          // `Info[] | undefined`, Info a two-record union (one arm's
          // scopeid f64, the other's `number | undefined`) — the structure
          // lowerOsNetworkInterfacesCall pinned.
          const shape = e.type.kind === "record" ? records.get(e.type.shapeId) : undefined;
          let ok = shape !== undefined && !shape.tuple && shape.fields.length === 0 && shape.indexValue !== undefined;
          const ivDef = ok && shape!.indexValue!.kind === "union" ? unions.get(shape!.indexValue!.unionId) : undefined;
          const arrArm = ivDef?.arms.find((a) => a.kind === "array");
          ok = ok && ivDef !== undefined && ivDef.arms.length === 2 && arrArm !== undefined && ivDef.arms.some((a) => a.kind === "undefinedT");
          const infoDef = ok && arrArm!.kind === "array" && arrArm!.elem.kind === "union" ? unions.get(arrArm!.elem.unionId) : undefined;
          ok = ok && infoDef !== undefined && infoDef.arms.length === 2 && infoDef.arms.every((a) => a.kind === "record");
          if (!ok) {
            err(`libCall os.networkInterfaces must return the NetworkInterfaceInfo dictionary record`, e.loc);
          }
          break;
        }
        if (e.fn === "qs.parse") {
          // Result: a pure index-signature record whose value union
          // carries a string arm and a string[] arm (undefined tolerated
          // — @types/node's Dict — and f64 too: the header-family
          // canonicalization interns every such dictionary with the
          // number arm, type-level only) — the structure
          // lowerQuerystringParseCall pinned.
          const shape = e.type.kind === "record" ? records.get(e.type.shapeId) : undefined;
          let ok = shape !== undefined && !shape.tuple && shape.fields.length === 0 && shape.indexValue !== undefined;
          const ivDef = ok && shape!.indexValue!.kind === "union" ? unions.get(shape!.indexValue!.unionId) : undefined;
          ok = ok && ivDef !== undefined &&
            ivDef.arms.some((a) => a.kind === "string") &&
            ivDef.arms.some((a) => a.kind === "array" && a.elem.kind === "string") &&
            ivDef.arms.every((a) => a.kind === "string" || a.kind === "array" || a.kind === "undefinedT" || a.kind === "f64");
          if (!ok) {
            err(`libCall qs.parse must return the ParsedUrlQuery dictionary record`, e.loc);
          }
          break;
        }
        if (e.fn === "child.onExit" || e.fn === "child.onError") {
          // The listener: a closure with no params, or exactly the
          // supported parameter shapes per event — exit takes (code:
          // number | null) with an optional (signal: string | null)
          // second parameter, error exactly (err: %Error).
          const cb = e.args[1];
          const cbT = cb?.type;
          const maxParams = e.fn === "child.onExit" ? 2 : 1;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= maxParams;
          if (ok && cbT?.kind === "func" && cbT.params.length >= 1) {
            const p = cbT.params[0]!;
            if (e.fn === "child.onExit") {
              const def = p.kind === "union" ? unions.get(p.unionId) : undefined;
              ok =
                def !== undefined &&
                def.arms.length === 2 &&
                def.arms[0]!.kind === "f64" &&
                def.arms[1]!.kind === "nullT";
              if (ok && cbT.params.length === 2) {
                const s = cbT.params[1]!;
                const sdef = s.kind === "union" ? unions.get(s.unionId) : undefined;
                ok =
                  sdef !== undefined &&
                  sdef.arms.length === 2 &&
                  sdef.arms.some((a) => a.kind === "string") &&
                  sdef.arms.some((a) => a.kind === "nullT");
              }
            } else {
              ok = p.kind === "object" && p.className === "%Error";
            }
          }
          if (!ok) {
            err(`libCall ${e.fn} callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "process.onExit" || e.fn === "process.offExit" ||
            e.fn === "stdin.onData" || e.fn === "stdin.onError") {
          // The listener: a void closure with no params, or exactly the
          // one supported parameter shape per event (code number / data
          // chunk bytes / error %Error).
          const cbT = e.args[0]?.type;
          let ok = cbT?.kind === "func" && cbT.ret.kind === "void" && cbT.params.length <= 1;
          if (ok && cbT?.kind === "func" && cbT.params.length === 1) {
            const p = cbT.params[0]!;
            if (e.fn === "stdin.onData") ok = p.kind === "bytes" && p.elem === "u8";
            else if (e.fn === "stdin.onError") ok = p.kind === "object" && p.className === "%Error";
            else ok = p.kind === "f64";
          }
          if (!ok) {
            err(`libCall ${e.fn} callback shape (frontend must fence)`, e.loc);
          }
          break;
        }
        if (e.fn === "spawnRes.status") {
          // Result is the module's interned `number | null` union.
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms[0]!.kind === "f64" &&
            def.arms[1]!.kind === "nullT";
          if (!ok) {
            err(`libCall spawnRes.status must return the 'number | null' union`, e.loc);
          }
          break;
        }
        if (e.fn === "spawnRes.signal") {
          // Result is the module's interned `string | null` union.
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms.some((a) => a.kind === "string") &&
            def.arms.some((a) => a.kind === "nullT");
          if (!ok) {
            err(`libCall spawnRes.signal must return the 'string | null' union`, e.loc);
          }
          break;
        }
        if (e.fn === "resp.body") {
          const bdef = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          if (!bdef || bdef.arms.length !== 2 || !bdef.arms.some((a) => a.kind === "webStream") || !bdef.arms.some((a) => a.kind === "nullT")) {
            err(`libCall resp.body must be \`ReadableStream | null\``, e.loc);
          }
          break;
        }
        if (e.fn === "headers.get") {
          // The sp.get row exactly: the interned `string | null` union.
          const hdef = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const hok =
            hdef &&
            hdef.arms.length === 2 &&
            hdef.arms.some((a) => a.kind === "string") &&
            hdef.arms.some((a) => a.kind === "nullT");
          if (!hok) {
            err(`libCall headers.get must return the 'string | null' union`, e.loc);
          }
          break;
        }
        if (e.fn === "sp.get") {
          // Result is the interned `string | null` union (the runtime
          // answers +1-or-NULL; the backend builds the arms).
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms.some((a) => a.kind === "string") &&
            def.arms.some((a) => a.kind === "nullT");
          if (!ok) {
            err(`libCall sp.get must return the 'string | null' union`, e.loc);
          }
          break;
        }
        if (e.fn === "sp.fromPairs") {
          const t = e.args[0]?.type;
          const ok = t && t.kind === "array" && t.elem.kind === "array" && t.elem.elem.kind === "string";
          if (!ok) {
            err(`libCall sp.fromPairs arg 0: expected string[][], got ${t?.kind}`, e.loc);
          }
          break;
        }
        if (e.fn === "sym.desc" || e.fn === "sym.keyFor") {
          // Result is the interned `string | undefined` union (the
          // runtime answers +1-or-NULL; the backend builds the arms).
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms.some((a) => a.kind === "string") &&
            def.arms.some((a) => a.kind === "undefinedT");
          if (!ok) {
            err(`libCall ${e.fn} must return the 'string | undefined' union`, e.loc);
          }
          break;
        }
        if (e.fn === "spawnRes.error") {
          // Result is the interned `%Error | undefined` union.
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms.some((a) => a.kind === "object" && a.className === "%Error") &&
            def.arms.some((a) => a.kind === "undefinedT");
          if (!ok) {
            err(`libCall spawnRes.error must return the 'Error | undefined' union`, e.loc);
          }
          break;
        }
        if (e.fn === "child.pid" || e.fn === "child.exitCode") {
          // pid: the interned `number | undefined`; exitCode: `number | null`.
          const wantUnit = e.fn === "child.pid" ? "undefinedT" : "nullT";
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms[0]!.kind === "f64" &&
            def.arms[1]!.kind === wantUnit;
          if (!ok) {
            err(
              `libCall ${e.fn} must return the 'number | ${wantUnit === "nullT" ? "null" : "undefined"}' union`,
              e.loc,
            );
          }
          break;
        }
        if (e.fn === "net.serverCloseBind") {
          // The bound close: (cbUnion) => netServer, cbUnion carrying a
          // void-returning func arm (≤1 param) and the undefined arm.
          const t = e.type;
          const cbU = t.kind === "func" && t.params.length === 1 ? t.params[0]! : null;
          const def = cbU?.kind === "union" ? unions.get(cbU.unionId) : undefined;
          const ok =
            t.kind === "func" && (t.ret.kind === "netServer" || t.ret.kind === "void") &&
            def &&
            def.arms.some((a) => a.kind === "func" && a.params.length <= 1 && a.ret.kind === "void") &&
            def.arms.some((a) => a.kind === "undefinedT");
          if (!ok) {
            err(`libCall net.serverCloseBind must produce the bound-close func type`, e.loc);
          }
          break;
        }
        if (e.fn === "child.stdout" || e.fn === "child.stderr") {
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms.some((a) => a.kind === "childStream") &&
            def.arms.some((a) => a.kind === "nullT");
          if (!ok) {
            err(`libCall ${e.fn} must return the 'Readable | null' union`, e.loc);
          }
          break;
        }
        if (e.fn === "island.castFail") {
          // The deferred boundary failure's typed dummy: a promise (the
          // only cast shape the frontend defers).
          if (e.type.kind !== "promise") {
            err(`libCall island.castFail must return a promise type, got ${e.type.kind}`, e.loc);
          }
          break;
        }
        if (e.fn === "global.undefRead" || e.fn === "global.esmRequireThrow") {
          // Always throws — the result type is whatever the declared type
          // of the undefined global mapped to (never materialized).
          break;
        }
        if (e.fn === "error.nodeThrow" || e.fn === "error.argTypeThrow" || e.fn === "error.propTypeThrow") {
          // Always throws — the result type is the replaced expression's
          // own (never materialized; the global.undefRead pattern). The
          // fs Chk ladders qualify: every validation failure throws
          // Node's typed error, and a full pass throws the trailing
          // compiler-rendered fence.
          break;
        }
        if (e.fn === "error.new") {
          // Which builtin the runtime constructs is named by the result type.
          if (!isBuiltinErrorObject(e.type)) {
            err(`libCall error.new must return a builtin error class, got ${e.type.kind}`, e.loc);
          }
          break;
        }
        if (e.fn === "error.newDom") {
          if (e.type.kind !== "object" || e.type.className !== "%DOMException") {
            err(`libCall error.newDom must return %DOMException, got ${e.type.kind}`, e.loc);
          }
          break;
        }
        if (e.fn === "error.domCode" || e.fn === "error.domHasCause" || e.fn === "error.domCause" || e.fn === "error.domClone") {
          // Receiver: exactly %DOMException (subclassing is fenced — the
          // hidden runtime slots admit no other layout).
          const recv = e.args[0];
          if (!recv || recv.type.kind !== "object" || recv.type.className !== "%DOMException") {
            err(`libCall ${e.fn} receiver must be %DOMException`, e.loc);
          }
          break;
        }
        if (e.fn === "class.instanceName") {
          if (e.args[0]?.type.kind !== "object") {
            err(`libCall class.instanceName takes a class instance`, e.loc);
          }
          if (e.type.kind !== "string") {
            err(`libCall class.instanceName must return string`, e.loc);
          }
          break;
        }
        if (e.fn === "class.name") {
          // The arg is any class value (program-dependent classval).
          if (e.args[0]?.type.kind !== "classval") {
            err(`libCall class.name takes a class value`, e.loc);
          }
          if (e.type.kind !== "string") {
            err(`libCall class.name must return string`, e.loc);
          }
          break;
        }
        if (e.fn === "assert.refEqBytes" || e.fn === "assert.bytesDeepEq") {
          // Both value slots: ONE static bytes type (the frontend's
          // same-static-type gate — a u8/u32 mix would memcmp garbage).
          const a = e.args[0]?.type;
          const b = e.args[1]?.type;
          if (a?.kind !== "bytes" || b === undefined || !typeEquals(a, b)) {
            err(`libCall ${e.fn} takes two same-typed bytes values`, e.loc);
          }
          break;
        }
        if (e.fn === "assert.refEqFn") {
          // ANY two function signatures: the compare is pointer identity.
          if (e.args[0]?.type.kind !== "func" || e.args[1]?.type.kind !== "func") {
            err(`libCall assert.refEqFn takes two function values`, e.loc);
          }
          break;
        }
        if (e.fn === "error.code") {
          // Receiver: any error-hierarchy object (a user subclass embeds
          // the code slot in its prefix); result: the interned
          // `string | undefined` union (the process.envGet pattern).
          const recv = e.args[0];
          if (!recv || recv.type.kind !== "object") {
            err(`libCall error.code receiver must be an error object`, e.loc);
            break;
          }
          const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
          const ok =
            def &&
            def.arms.length === 2 &&
            def.arms[0]!.kind === "string" &&
            def.arms[1]!.kind === "undefinedT";
          if (!ok) {
            err(`libCall error.code must return the 'string | undefined' union`, e.loc);
          }
          break;
        }
        if (
          e.fn.startsWith("readable.") || e.fn.startsWith("writable.") ||
          e.fn.startsWith("duplex.") || e.fn.startsWith("transform.") ||
          e.fn.startsWith("passthrough.") || e.fn === "stream.destroy" ||
          e.fn === "stream.destroyErr" || e.fn === "stream.destroyDyn" || e.fn === "stream.prop" || e.fn === "stream.dynThis" ||
          e.fn === "stream.errored" || e.fn === "stream.finished" ||
          e.fn === "stream.finishedDyn" || e.fn === "stream.pipeline" ||
          e.fn === "stream.pipelineDyn"
        ) {
          // Receiver/result: stream-hierarchy objects (a class whose base
          // chain reaches a runtime stream class). Constructors have no
          // receiver — their RESULT names the class; chaining forms
          // return the receiver's static type; pipe returns its
          // destination's.
          const isStreamObject = (t: IrType | undefined): boolean => {
            if (t?.kind !== "object") return false;
            let name: string | undefined = t.className;
            while (name !== undefined) {
              if (RUNTIME_STREAM_CLASSES.has(name)) return true;
              name = classes.get(name)?.base;
            }
            return false;
          };
          if (e.fn.endsWith(".new")) {
            if (!isStreamObject(e.type)) {
              err(`libCall ${e.fn} must return a stream class, got ${e.type.kind}`, e.loc);
            }
            for (let i = sig.argTypes.length; i < e.args.length; i++) {
              if (e.args[i]!.type.kind !== "func") {
                err(`libCall ${e.fn} option callback ${i} must be a func`, e.loc);
              }
            }
            break;
          }
          if (e.fn.endsWith(".newDyn")) {
            // The dyn-options constructor: (optsDyn) → the stream class.
            if (!isStreamObject(e.type)) {
              err(`libCall ${e.fn} must return a stream class, got ${e.type.kind}`, e.loc);
            }
            break;
          }
          if (e.fn.endsWith(".initDyn")) {
            // (recv, optsDyn, flags, ...fallback wrapper closures).
            if (!isStreamObject(e.args[0]?.type)) {
              err(`libCall ${e.fn} receiver must be a stream-hierarchy object`, e.loc);
            }
            for (let i = sig.argTypes.length; i < e.args.length; i++) {
              if (e.args[i]!.type.kind !== "func") {
                err(`libCall ${e.fn} fallback callback ${i} must be a func`, e.loc);
              }
            }
            if (e.type.kind !== "void") err(`libCall ${e.fn} must be void`, e.loc);
            break;
          }
          if (e.fn === "stream.finished" || e.fn === "stream.finishedDyn") {
            // (recv, cb) → the cleanup closure.
            if (!isStreamObject(e.args[0]?.type)) {
              err(`libCall ${e.fn} receiver must be a stream-hierarchy object`, e.loc);
            }
            const cbK = e.args[1]?.type.kind;
            if (e.fn === "stream.finished" ? cbK !== "func" : cbK !== "dyn") {
              err(`libCall ${e.fn} callback must be ${e.fn === "stream.finished" ? "a func" : "dyn"}`, e.loc);
            }
            if (e.type.kind !== "func") {
              err(`libCall ${e.fn} must return the cleanup closure, got ${e.type.kind}`, e.loc);
            }
            break;
          }
          if (e.fn === "stream.pipeline" || e.fn === "stream.pipelineDyn") {
            // (count, s1..sn, cb) → the destination's type.
            const count = e.args[0];
            const n = count?.kind === "numLit" ? count.value : -1;
            if (n < 2 || e.args.length !== n + 2) {
              err(`libCall ${e.fn} count/arity mismatch`, e.loc);
              break;
            }
            for (let i = 1; i <= n; i++) {
              if (!isStreamObject(e.args[i]?.type)) {
                err(`libCall ${e.fn} stage ${i} must be a stream-hierarchy object`, e.loc);
              }
            }
            const cbK = e.args[n + 1]?.type.kind;
            if (e.fn === "stream.pipeline" ? cbK !== "func" : cbK !== "dyn") {
              err(`libCall ${e.fn} callback must be ${e.fn === "stream.pipeline" ? "a func" : "dyn"}`, e.loc);
            }
            if (!typeEquals(e.type, e.args[n]!.type)) {
              err(`libCall ${e.fn} must return its destination's type`, e.loc);
            }
            break;
          }
          if (e.fn === "readable.fromArr") {
            // No receiver: the seed array leads; the result is the class.
            if (e.args[0]?.type.kind !== "array" || !isStreamObject(e.type)) {
              err(`libCall readable.fromArr must take an array and return a stream class`, e.loc);
            }
            break;
          }
          if (e.fn === "readable.fromAgen") {
            // No receiver either: the SOURCE generator leads. The yield
            // type is checked here and not only in the lowering, because
            // the runtime pump takes the generator's OUT slot as a
            // reference and hands it straight to the readable buffer — a
            // f64 or bool yield would be read as a pointer.
            const g = e.args[0]?.type;
            if (g?.kind !== "asyncGenerator" || !isStreamObject(e.type)) {
              err(`libCall readable.fromAgen must take an async generator and return a stream class`, e.loc);
            } else if (!(g.yieldT.kind === "string" ||
                         (g.yieldT.kind === "bytes" && g.yieldT.elem === "u8"))) {
              err(`libCall readable.fromAgen source yields ${typeKey(g.yieldT)}, not string or bytes<u8>`, e.loc);
            }
            break;
          }
          if (!isStreamObject(e.args[0]?.type)) {
            err(`libCall ${e.fn} receiver must be a stream-hierarchy object`, e.loc);
            break;
          }
          if (e.fn === "readable.nextChunk" || e.fn === "readable.nextChunkDyn") {
            if (e.type.kind !== "promise") {
              err(`libCall ${e.fn} must return a promise, got ${e.type.kind}`, e.loc);
            }
            break;
          }
          if (e.fn === "readable.pause" || e.fn === "readable.resume" ||
              e.fn === "readable.unpipe" || e.fn === "writable.end" ||
              e.fn === "readable.setEncoding" || e.fn === "readable.pushEncoding" ||
              e.fn === "stream.destroy" || e.fn === "stream.destroyErr" ||
              e.fn === "stream.destroyDyn" || e.fn === "stream.dynThis" || e.fn === "readable.objectMode") {
            if (!typeEquals(e.type, e.args[0]!.type)) {
              err(`libCall ${e.fn} must return its receiver's type (the chaining 'this')`, e.loc);
            }
            break;
          }
          if (e.fn === "readable.pipe") {
            if (!isStreamObject(e.args[1]?.type) || !typeEquals(e.type, e.args[1]!.type)) {
              err(`libCall readable.pipe must return its destination's type`, e.loc);
            }
            break;
          }
          if (e.fn === "readable.read" || e.fn === "readable.flowing" || e.fn === "stream.errored") {
            const def = e.type.kind === "union" ? unions.get(e.type.unionId) : undefined;
            const wantArm = (t: IrType): boolean =>
              e.fn === "readable.read" ? t.kind === "bytes" :
              e.fn === "readable.flowing" ? t.kind === "bool" :
              t.kind === "object";
            const ok = def && def.arms.length === 2 &&
              def.arms.some(wantArm) && def.arms.some((a) => a.kind === "nullT");
            if (!ok) err(`libCall ${e.fn} must return its nullable union`, e.loc);
            break;
          }
          if (e.fn === "stream.prop") {
            if (e.type.kind !== "bool" && e.type.kind !== "f64") {
              err(`libCall stream.prop must be bool or f64, got ${e.type.kind}`, e.loc);
            }
            break;
          }
          // The adopt answers a promise of either payload (a void-inner slot
          // reads the same runtime promise; the payload is never read).
          if (e.fn === "dyn.adoptPromise") {
            if (e.type.kind !== "promise") err(`libCall ${e.fn} must be a promise`, e.loc);
            break;
          }
          // timers/promises setTimeout with a value: the promise's inner is the value's type.
          if (e.fn === "tp.setTimeoutV" || e.fn === "tp.setTimeoutVS") {
            if (e.type.kind !== "promise") err(`libCall ${e.fn} must be a promise`, e.loc);
            break;
          }
          // arr.freeze answers the array it froze: the result is the argument's own type, whatever the element.
          if (e.fn === "arr.freeze") {
            if (e.args[0]?.type.kind !== "array" || !typeEquals(e.type, e.args[0].type)) err(`libCall arr.freeze must answer its array argument's type`, e.loc);
            break;
          }
          if (!typeEquals(e.type, sig.result)) {
            err(`libCall ${e.fn} must be ${sig.result.kind}, got ${e.type.kind}`, e.loc);
          }
          break;
        }
        if (e.fn.startsWith("emitter.") && e.fn !== "emitter.setDefaultMax" &&
            e.fn !== "emitter.setDefaultMaxChk" &&
            e.fn !== "emitter.getDefaultMax" && e.fn !== "emitter.checkListener" && e.fn !== "emitter.bindNextThis" && e.fn !== "emitter.setOwner") {
          // Receiver: an emitter-hierarchy object (the %EventEmitter class
          // itself, or a class whose base chain reaches it). emitter.new
          // has no receiver — its RESULT is the bare emitter class.
          const isEmitterObject = (t: IrType | undefined): boolean => {
            if (t?.kind !== "object") return false;
            let name: string | undefined = t.className;
            while (name !== undefined) {
              if (name === RUNTIME_EMITTER_CLASS) return true;
              name = classes.get(name)?.base;
            }
            return false;
          };
          if (e.fn === "emitter.new") {
            if (e.type.kind !== "object" || e.type.className !== RUNTIME_EMITTER_CLASS) {
              err(`libCall emitter.new must return '%EventEmitter', got ${e.type.kind}`, e.loc);
            }
            break;
          }
          if (e.fn === "emitter.fromDyn") {
            if (!(e.type.kind === "object" && e.type.className === RUNTIME_EMITTER_CLASS)) {
              err(`libCall emitter.fromDyn must be the runtime emitter object`, e.loc);
            }
            break;
          }
          if (!isEmitterObject(e.args[0]?.type)) {
            err(`libCall ${e.fn} receiver must be an emitter-hierarchy object`, e.loc);
            break;
          }
          // The chaining forms return the receiver's own static class.
          if (e.fn === "emitter.on" || e.fn === "emitter.onTwin" || e.fn === "emitter.off" ||
              e.fn === "emitter.onDyn" || e.fn === "emitter.offDyn" ||
              e.fn === "emitter.onData" || e.fn === "emitter.onDataDyn" ||
              e.fn === "emitter.removeAll" || e.fn === "emitter.setMax" ||
              e.fn === "emitter.setMaxChk") {
            if (!typeEquals(e.type, e.args[0]!.type)) {
              err(`libCall ${e.fn} must return its receiver's type (the chaining 'this')`, e.loc);
            }
            // The listener slots carry closures (the dyn family's checked-
            // dynamic listener is table-checked; its adapter is a func).
            if ((e.fn === "emitter.on" || e.fn === "emitter.onTwin" || e.fn === "emitter.off" || e.fn === "emitter.onData") && e.args[2]?.type.kind !== "func") {
              err(`libCall ${e.fn} listener must be a func`, e.loc);
            }
            if (e.fn === "emitter.onTwin") {
              const tw = e.args[5]?.type;
              if (tw?.kind !== "func") {
                err(`libCall emitter.onTwin twin must be a func`, e.loc);
              }
            }
            if ((e.fn === "emitter.onDyn" || e.fn === "emitter.onDataDyn") && e.args[3]?.type.kind !== "func") {
              err(`libCall ${e.fn} adapter must be a func`, e.loc);
            }
            break;
          }
          if (e.fn === "emitter.emitData") {
            const chunkT = e.args[2]?.type;
            const ok = chunkT !== undefined &&
              ((chunkT.kind === "bytes" && chunkT.elem === "u8") || chunkT.kind === "string");
            if (!ok) err(`libCall emitter.emitData chunk must be bytes<u8> or string`, e.loc);
            if (e.type.kind !== "bool") err(`libCall emitter.emitData must be bool`, e.loc);
            break;
          }
          if (e.fn === "emitter.countFn" && e.args[2]?.type.kind !== "func") {
            err(`libCall emitter.countFn listener must be a func`, e.loc);
            break;
          }
          if (e.fn === "emitter.emitError" && e.args[2]?.type.kind !== "object") {
            err(`libCall emitter.emitError payload must be an error-hierarchy object`, e.loc);
            break;
          }
          if (e.fn === "emitter.fork") {
            if (e.type.kind !== "object" || e.type.className !== RUNTIME_EMITTER_CLASS) err(`libCall emitter.fork must answer the emitter`, e.loc);
            break;
          }
          if (e.fn === "emitter.names") {
            const ok = e.type.kind === "array" && e.type.elem.kind === "string";
            if (!ok) err(`libCall emitter.names must return string[]`, e.loc);
            break;
          }
          if (e.fn === "emitter.listeners") {
            const ok = e.type.kind === "array" && e.type.elem.kind === "func";
            if (!ok) err(`libCall emitter.listeners must return a func array`, e.loc);
            break;
          }
          if (e.fn === "emitter.emit" || e.fn === "emitter.count" ||
              e.fn === "emitter.getMax" || e.fn === "emitter.ctor" ||
              e.fn === "emitter.countFn" || e.fn === "emitter.emitError" || e.fn === "emitter.emitDyn") {
            if (!typeEquals(e.type, sig.result)) {
              err(`libCall ${e.fn} must be ${sig.result.kind}, got ${e.type.kind}`, e.loc);
            }
            break;
          }
        }
        if (e.fn === "error.ctor" || e.fn === "error.toString" || e.fn === "error.stack" || e.fn === "error.captureStack" ||
            e.fn === "error.propSet" || e.fn === "error.propGet" || e.fn === "error.setCause" || e.fn === "error.installOptions" || e.fn === "error.installRequiredCause") {
          const recv = e.args[0];
          const wantErrorRoot = e.fn === "error.toString" || e.fn === "error.stack" || e.fn === "error.captureStack" ||
            e.fn === "error.propSet" || e.fn === "error.propGet" || e.fn === "error.setCause" || e.fn === "error.installOptions" || e.fn === "error.installRequiredCause";
          const ok =
            recv &&
            isBuiltinErrorObject(recv.type) &&
            (!wantErrorRoot || (recv.type.kind === "object" && recv.type.className === "%Error"));
          if (!ok) {
            err(
              `libCall ${e.fn} receiver must be ${wantErrorRoot ? "'%Error'" : "a builtin error class"}`,
              e.loc,
            );
          }
        }
        // dyn.adoptPromise answers a promise of either payload (see its sig).
        // stream.onData/onEnd answer the receiver, or void in statement position.
        const streamListenerResult =
          (e.fn === "stream.onData" || e.fn === "stream.onEnd") &&
          (e.type.kind === "void" || e.type.kind === "childStream");
        if (e.fn === "dyn.adoptPromise" || e.fn === "tp.setTimeoutV" || e.fn === "tp.setTimeoutVS" || e.fn === "tp.setTimeoutVoid" || e.fn === "tp.setTimeoutVoidS" ? e.type.kind !== "promise" : !streamListenerResult && !(e.fn === "arr.freeze" && e.args[0]?.type.kind === "array" && typeEquals(e.type, e.args[0].type)) && !typeEquals(e.type, sig.result)) {
          err(`libCall ${e.fn} must be ${sig.result.kind}, got ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "jsonStringify": {
        checkExpr(e.value);
        if (e.type.kind !== "string") {
          err(`jsonStringify must be string, got ${e.type.kind}`, e.loc);
        }
        // The value's STATIC type drives the emitted serializer — it must be
        // JSON-safe (the frontend rejects the rest with a specific message).
        // A dyn ROOT is the one non-static shape allowed: the runtime's dyn
        // walker serializes it (scr_dyn_format_j), no emitted serializer.
        if (
          e.value.type.kind !== "dyn" &&
          !isJsonSafeType(e.value.type, (id) => records.get(id), (id) => unions.get(id), true, true)
        ) {
          err(`jsonStringify of non-JSON-safe type ${e.value.type.kind}`, e.loc);
        }
        break;
      }
      case "dynCheck": {
        checkExpr(e.value);
        expectType(e.value, DYN, "dynCheck operand");
        // The target drives the emitted validator/builder: non-dyn,
        // non-void, JSON-representable (closures/class instances can never
        // be found inside a JSON dyn — the frontend rejects those casts).
        // Bare undefined-armed unions of JSON-safe arms are additionally
        // valid: the checked-dynamic tree holds a first-class undefined value (overflow
        // reads), which matches exactly the undefined arm.
        const jsonOk = (t: IrType): boolean =>
          isJsonSafeType(t, (id) => records.get(id), (id) => unions.get(id));
        const undefArmedOk =
          e.type.kind === "union" &&
          (unions.get(e.type.unionId)?.arms.every((a) => a.kind === "undefinedT" || jsonOk(a)) ??
            false);
        // bytes<u8> targets extract the checked-dynamic tree's bytes kind (a copy).
        const bytesOk = e.type.kind === "bytes" && e.type.elem === "u8";
        // A BUILTIN ERROR target extracts the checked-dynamic tree's error
        // encoding (the "%error" marker object caughtToDyn builds). The
        // root takes the marker test alone; a subclass adds the identity
        // cache's preorder-interval test, which is the same question
        // `x instanceof TypeError` asks of a static value.
        const errorOk = e.type.kind === "object" && isDynErrorClass(e.type.className);
        // FUNCTION targets unwrap the checked-dynamic tree's function
        // kind — adaptable ones may also wrap in the per-target adapter;
        // non-adaptable ones are EXACT-UNWRAP-ONLY (any other function
        // value throws — the emitters skip the adapter branch).
        const funcOk = e.type.kind === "func";
        // Runtime HANDLE targets unwrap the checked-dynamic tree's handle kind by tag (a
        // retained reference, no copy — DYN_HANDLE_KINDS).
        const handleOk = DYN_HANDLE_KINDS.has(e.type.kind);
        // Composites whose every leaf is checkable ride the same walker,
        // one check per field -- a byte field is no less checkable for
        // having a record around it.
        // The nested walk is the EXPENSIVE one and it is asked LAST, not
        // bound first. Every predicate above it is a kind test or a set
        // lookup; canDynCheckTo is a full recursive walk of the type, and
        // binding it to a const made every dynCheck node pay for a walk
        // the short-circuit below then threw away. MEASURED on app182:
        // 2,006 dynCheck nodes reach here and 1,655 of them (82.5%) are
        // already answered by a predicate above, so the walk decided
        // nothing. Same condition, same answers, same diagnostics -- && was
        // always going to short-circuit; the const was what stopped it.
        if (
          !jsonOk(e.type) && !undefArmedOk && !bytesOk && !errorOk && !funcOk && !handleOk &&
          !keptCanDynCheckTo(e.type, records, unions)
        ) {
          err(`dynCheck against non-JSON-representable type ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "awaitExpr": {
        checkExpr(e.value);
        if (e.value.type.kind !== "promise") {
          err(`await of non-promise ${e.value.type.kind}`, e.loc);
        } else if (!typeEquals(e.type, e.value.type.inner)) {
          err(`await type ${e.type.kind} != promise inner ${e.value.type.inner.kind}`, e.loc);
        }
        if (!fn.async) err("await outside an async function", e.loc);
        break;
      }
      case "yieldExpr": {
        if (fn.generator === undefined) {
          err("yield outside a generator function", e.loc);
          break;
        }
        // The nodes async flag and the functions must agree exactly. They
        // select DIFFERENT runtime yield helpers (scr_agen_yield_* takes a
        // microtask hop and settles a promise; scr_gen_yield_* does
        // neither), so a mismatch is a silently wrong program, not a
        // crash — which is why it is checked rather than assumed.
        if ((e.async === true) !== (fn.async === true)) {
          err(
            `yieldExpr async=${e.async === true} inside a function whose async=${fn.async === true}`,
            e.loc,
          );
        }
        if (e.value === null) {
          err("yieldExpr with no operand (the frontend fills undefined)", e.loc);
          break;
        }
        checkExpr(e.value);
        if (!typeEquals(e.value.type, fn.generator.yieldT)) {
          err(`yield operand ${typeKey(e.value.type)} != yield channel ${typeKey(fn.generator.yieldT)}`, e.loc);
        }
        // The undefined next-channel has no C value form: such yields are
        // void-typed (statement position only — the frontend fences reads).
        if (fn.generator.nextT.kind === "undefinedT") {
          if (e.type.kind !== "void") err("yield result must be void on an undefined next-channel", e.loc);
        } else if (!typeEquals(e.type, fn.generator.nextT)) {
          err(`yield result ${typeKey(e.type)} != next channel ${typeKey(fn.generator.nextT)}`, e.loc);
        }
        break;
      }
      case "genResume": {
        checkExpr(e.gen);
        if (e.gen.type.kind !== "generator") {
          err(`genResume on ${e.gen.type.kind}`, e.loc);
          break;
        }
        const genT = e.gen.type;
        if (e.arg !== null) checkExpr(e.arg);
        if (e.mode === "next") {
          if (e.arg === null) {
            if (genT.nextT.kind !== "undefinedT" && genT.nextT.kind !== "dyn") {
              err(`valueless next() on a ${typeKey(genT.nextT)} next-channel`, e.loc);
            }
          } else if (!typeEquals(e.arg.type, genT.nextT)) {
            err(`next argument ${typeKey(e.arg.type)} != next channel ${typeKey(genT.nextT)}`, e.loc);
          }
        } else if (e.mode === "return") {
          if (e.arg !== null && !typeEquals(e.arg.type, genT.retT)) {
            err(`return argument ${typeKey(e.arg.type)} != return channel ${typeKey(genT.retT)}`, e.loc);
          }
        } else {
          // throw: any throwable payload (the throw statement's rule).
          if (e.arg === null) {
            err("genResume throw with no payload", e.loc);
          } else if (e.arg.type.kind === "caught") {
            // yield* forwarding a caught payload into the delegate: a binding read, re-raised by scr_rethrow.
            if (e.arg.kind !== "varRef") err("genResume throw of a caught value that is not a binding", e.loc);
          } else if (e.arg.type.kind === "void" || e.arg.type.kind === "dyn") {
            err(`genResume throw of a ${e.arg.type.kind} value`, e.loc);
          }
        }
        // The result is the IteratorResult record { done: bool, value: V }
        // with V dyn (the any/unknown channel) or an undefined-armed union.
        if (e.type.kind !== "record") {
          err(`genResume result is ${e.type.kind}, not a record`, e.loc);
          break;
        }
        const rec = records.get(e.type.shapeId);
        const doneF = rec?.fields.find((f) => f.name === "done");
        const valueF = rec?.fields.find((f) => f.name === "value");
        if (!rec || rec.fields.length !== 2 || doneF?.type.kind !== "bool" || valueF === undefined) {
          err(`genResume result record ${e.type.shapeId} is not { done: bool, value: V }`, e.loc);
          break;
        }
        if (valueF.type.kind === "dyn") break;
        const vdef = valueF.type.kind === "union" ? unions.get(valueF.type.unionId) : undefined;
        if (!vdef || !vdef.arms.some((a) => a.kind === "undefinedT")) {
          err(`genResume value slot ${typeKey(valueF.type)} is neither dyn nor an undefined-armed union`, e.loc);
        }
        break;
      }

      case "agenResume": {
        checkExpr(e.gen);
        if (e.gen.type.kind !== "asyncGenerator") {
          err(`agenResume on ${e.gen.type.kind}`, e.loc);
          break;
        }
        const genT = e.gen.type;
        if (e.arg !== null) checkExpr(e.arg);
        if (e.mode === "next") {
          if (e.arg === null) {
            if (genT.nextT.kind !== "undefinedT" && genT.nextT.kind !== "dyn") {
              err(`valueless next() on a ${typeKey(genT.nextT)} next-channel`, e.loc);
            }
          } else if (!typeEquals(e.arg.type, genT.nextT)) {
            err(`next argument ${typeKey(e.arg.type)} != next channel ${typeKey(genT.nextT)}`, e.loc);
          }
        } else if (e.mode === "return") {
          if (e.arg !== null && !typeEquals(e.arg.type, genT.retT)) {
            err(`return argument ${typeKey(e.arg.type)} != return channel ${typeKey(genT.retT)}`, e.loc);
          }
        } else {
          if (e.arg === null) {
            err("agenResume throw with no payload", e.loc);
          } else if (e.arg.type.kind === "void" || e.arg.type.kind === "dyn") {
            err(`agenResume throw of a ${e.arg.type.kind} value`, e.loc);
          } else if (e.arg.type.kind === "caught" && e.arg.kind !== "varRef") {
            // A caught snapshot forwarded by yield*: only a catch binding can be re-raised into the caller's cell.
            err("agenResume throw of a caught value that is not a binding", e.loc);
          }
        }
        // The result is a PROMISE over the same IteratorResult record the
        // synchronous lane builds — the one structural difference between
        // the two resume nodes, and the reason they are separate kinds.
        if (e.type.kind !== "promise") {
          err(`agenResume result is ${e.type.kind}, not a promise`, e.loc);
          break;
        }
        const inner = e.type.inner;
        if (inner.kind !== "record") {
          err(`agenResume promise inner is ${inner.kind}, not a record`, e.loc);
          break;
        }
        const arec = records.get(inner.shapeId);
        const adoneF = arec?.fields.find((f) => f.name === "done");
        const avalueF = arec?.fields.find((f) => f.name === "value");
        if (!arec || arec.fields.length !== 2 || adoneF?.type.kind !== "bool" || avalueF === undefined) {
          err(`agenResume result record ${inner.shapeId} is not { done: bool, value: V }`, e.loc);
          break;
        }
        if (avalueF.type.kind === "dyn") break;
        const avdef = avalueF.type.kind === "union" ? unions.get(avalueF.type.unionId) : undefined;
        if (!avdef || !avdef.arms.some((a) => a.kind === "undefinedT")) {
          err(`agenResume value slot ${typeKey(avalueF.type)} is neither dyn nor an undefined-armed union`, e.loc);
        }
        break;
      }
      case "awaitUnionExpr": {
        checkExpr(e.value);
        const def = e.value.type.kind === "union" ? unions.get(e.value.type.unionId) : undefined;
        const promiseArm = def?.arms[e.promiseTag];
        if (!def) {
          err(`awaitUnion of non-union ${e.value.type.kind}`, e.loc);
        } else if (promiseArm?.kind !== "promise") {
          err(`awaitUnion arm ${e.promiseTag} is not a promise`, e.loc);
        } else if (!def.arms.every((a, i) => i === e.promiseTag || isUnitType(a))) {
          err("awaitUnion union has non-unit arms beside the promise", e.loc);
        } else if (e.type.kind === "void") {
          if (promiseArm.inner.kind !== "void") {
            err("awaitUnion void result over a value-carrying promise", e.loc);
          }
        } else if (e.type.kind !== "union") {
          err(`awaitUnion result is ${e.type.kind}, not void or a union`, e.loc);
        } else {
          const res = unions.get(e.type.unionId);
          const covered =
            res &&
            res.arms.some((a) => typeEquals(a, promiseArm.inner)) &&
            def.arms.every(
              (a, i) => i === e.promiseTag || res.arms.some((b) => typeEquals(a, b)),
            );
          if (!covered) err("awaitUnion result union misses an arm", e.loc);
        }
        if (!fn.async) err("await outside an async function", e.loc);
        break;
      }
      case "newPromise": {
        checkExpr(e.executor);
        if (e.type.kind !== "promise") {
          err("newPromise must have promise type", e.loc);
          break;
        }
        const inner = e.type.inner;
        const exec = e.executor.type;
        if (exec.kind !== "func" || exec.params.length > 2) {
          err("newPromise executor must be (resolve?, reject?) => void", e.loc);
          break;
        }
        if (exec.params.length === 2) {
          // The reject closure's one shape: (reason: dyn) => void — any
          // rejection value, the thrown-value representation (scr_throw_dyn).
          const rj = exec.params[1]!;
          if (
            rj.kind !== "func" ||
            rj.ret.kind !== "void" ||
            rj.params.length !== 1 ||
            rj.params[0]!.kind !== "dyn"
          ) {
            err("newPromise reject param must be (dyn) => void", e.loc);
          }
        }
        if (exec.params.length >= 1) {
          const rp = exec.params[0]!;
          if (rp.kind !== "func" || rp.ret.kind !== "void") {
            err("newPromise resolve must be a void-returning function", e.loc);
            break;
          }
          const expectsArg = inner.kind !== "void";
          // The ADOPTING form: the resolve parameter is the settle-or-value
          // union over the promised type, so the executor may hand it a
          // promise and the emitters follow that promise instead of
          // fulfilling with it (lower-classes.ts,
          // executorResolveAdoptionUnion).
          const adopts =
            expectsArg &&
            rp.params.length === 1 &&
            settleOrValuePromiseTag(rp.params[0]!, inner, (id) => unions.get(id)?.arms) >= 0;
          if (expectsArg && !adopts && (rp.params.length !== 1 || !typeEquals(rp.params[0]!, inner))) {
            err(`newPromise resolve param must be (${inner.kind}) => void`, e.loc);
          }
          if (!expectsArg && rp.params.length !== 0) {
            err("newPromise<void> resolve takes no argument", e.loc);
          }
        }
        break;
      }
      case "promiseWithResolvers": {
        // The record shape: promise: Promise<T>, resolve: (T) => void
        // (() => void when T is void), reject: (%Error) => void.
        if (e.type.kind !== "record") {
          err("promiseWithResolvers must have record type", e.loc);
          break;
        }
        const shape = records.get(e.type.shapeId);
        const fields = new Map(shape?.fields.map((f) => [f.name, f.type]) ?? []);
        const prom = fields.get("promise");
        const resolve = fields.get("resolve");
        const reject = fields.get("reject");
        if (!shape || shape.fields.length !== 3 || !prom || !resolve || !reject) {
          err("promiseWithResolvers record must be { promise, resolve, reject }", e.loc);
          break;
        }
        if (prom.kind !== "promise") {
          err("promiseWithResolvers promise field must be a promise", e.loc);
          break;
        }
        const inner = prom.inner;
        if (resolve.kind !== "func" || resolve.ret.kind !== "void") {
          err("promiseWithResolvers resolve must be a void-returning function", e.loc);
        } else if (inner.kind === "void" ? resolve.params.length !== 0
                 : resolve.params.length !== 1 || !typeEquals(resolve.params[0]!, inner)) {
          err(`promiseWithResolvers resolve param must match the promise's inner type`, e.loc);
        }
        if (
          reject.kind !== "func" ||
          reject.ret.kind !== "void" ||
          reject.params.length !== 1 ||
          reject.params[0]!.kind !== "dyn"
        ) {
          err("promiseWithResolvers reject must be (dyn) => void", e.loc);
        }
        break;
      }
      case "wsCtor": {
        // The WebSocket global's construct signature. The one structural
        // proof (wsGlobalPlan) the frontend gate and the emitter also
        // read: a shape it declines is one whose record the emitter
        // would leave partly uninitialized, so it must never reach IR.
        if (wsGlobalPlan(e.type, (id) => records.get(id), (id) => unions.get(id)) === null) {
          err("wsCtor type is not the WebSocket global's construct signature", e.loc);
        }
        break;
      }
      case "jsMarshal": {
        checkExpr(e.value);
        if (e.type.kind !== "jsval") err(`jsMarshal must be jsval, got ${e.type.kind}`, e.loc);
        const src = e.value.type;
        // The marshal direction admits qualifying closures (host-function
        // wrapping) on top of the JSON-safe set; jsExit does not. Typed
        // closures (per-param call-time conversion through the exit
        // machinery) are the wider func shape.
        // Typed arrays and URLs marshal IN (an engine typed-array copy /
        // an engine URL built from the components) without ever joining
        // the round-trip (JSON) set — the frontend's union lift narrows
        // union arms before marshaling, so bare bytes/url operands are
        // exactly what it produces.
        if (
          src.kind !== "bytes" &&
          src.kind !== "url" &&
          src.kind !== "dyn" && // dyn values deep-copy in (data kinds; the runtime throws on boxes)
          // A STATIC promise crosses as a real engine thenable when its
          // fulfillment is in the reverse bridge's payload domain
          // (scr_jsval_from_promise — the async-callback return bridge).
          !(src.kind === "promise" && islandPromisePayloadTag(src.inner) !== null) &&
          !canMarshalIntoIsland(src, (id) => records.get(id), (id) => unions.get(id)) &&
          !canMarshalTypedFuncIntoIsland(src, (id) => records.get(id), (id) => unions.get(id))
        ) {
          err(`jsMarshal of unmarshalable type ${src.kind}`, e.loc);
        }
        break;
      }
      case "jsOp": {
        for (const a of e.args) checkExpr(a);
        if (e.type.kind !== jsOpResultKind(e.op)) {
          err(`jsOp ${e.op} must be ${jsOpResultKind(e.op)}, got ${e.type.kind}`, e.loc);
        }
        const named =
          e.op === "getProp" || e.op === "setProp" || e.op === "callMethod" || e.op === "optCallMethod" || e.op === "globalGet" ||
          e.op === "callSpread"; // the spread expression's source spelling (V8's nullish text spells it)
        if (named !== (e.name !== undefined)) {
          err(`jsOp ${e.op} ${named ? "requires" : "forbids"} a name`, e.loc);
        }
        const arity: Record<string, number | null> = {
          add: 2, sub: 2, mul: 2, div: 2, mod: 2, pow: 2,
          lt: 2, le: 2, gt: 2, ge: 2, eq: 2, neq: 2, instanceOf: 2,
          neg: 1, plus: 1, truthy: 1, not: 1, typeof: 1, toStr: 1,
          getProp: 1, setProp: 2, getIdx: 2, setIdx: 3, globalGet: 0,
          undefLit: 0, nullLit: 0, iterNew: 1, defineGetter: 3, objSpread: 2,
          callSpread: 3, // callee + pre array + spread source
          callMethod: null, optCallMethod: null, callFn: null, construct: null, // receiver/callee + any number of args
          objLit: null, arrLit: null, tplStrings: null, // variable length (objLit: key/value pairs; tplStrings: n cooked + n raw)
        };
        const want = arity[e.op];
        if (want !== null && want !== undefined && e.args.length !== want) {
          err(`jsOp ${e.op} takes ${want} arg(s), got ${e.args.length}`, e.loc);
        }
        if (want === null && e.op !== "objLit" && e.op !== "arrLit" && e.op !== "tplStrings" && e.args.length < 1) {
          err(`jsOp ${e.op} needs a receiver/callee arg`, e.loc);
        }
        if (e.op === "objLit" && e.args.length % 2 !== 0) {
          err("jsOp objLit takes key/value pairs", e.loc);
        }
        if (e.op === "tplStrings" && e.args.length % 2 !== 0) {
          err("jsOp tplStrings takes n cooked + n raw strings", e.loc);
        }
        for (const a of e.args) {
          if (a.type.kind !== "jsval") err(`jsOp ${e.op} arg must be jsval, got ${a.type.kind}`, e.loc);
        }
        break;
      }
      case "jsExit": {
        checkExpr(e.value);
        expectType(e.value, JSVAL, "jsExit operand");
        if (!canExitIslandToType(e.type, (id) => records.get(id), (id) => unions.get(id))) {
          err(`jsExit to non-extractable type ${e.type.kind}`, e.loc);
        }
        break;
      }
      case "jsBridgePromise": {
        checkExpr(e.value);
        expectType(e.value, JSVAL, "jsBridgePromise operand");
        // The settled engine value crosses as a HANDLE (or not at all) —
        // plus the ONE converting payload: an `any[]`-declared
        // fulfillment exits Array.isArray-gated by reference AT THE
        // SETTLE (SCR_ISLP_JSVAL_ARR); every other typed use exits later.
        if (
          e.type.kind !== "promise" ||
          (e.type.inner.kind !== "jsval" &&
            e.type.inner.kind !== "void" &&
            !(e.type.inner.kind === "array" && e.type.inner.elem.kind === "jsval"))
        ) {
          err("jsBridgePromise must be a promise of jsval, void, or jsval-element array", e.loc);
        }
        break;
      }
      default: {
        const _exhaustive: never = e;
        void _exhaustive;
      }
    }
  }

  // `continue` needs an enclosing loop; `break` an enclosing loop OR switch.
  let loopDepth = 0;
  let breakableDepth = 0;
  // Labeled jump targets, innermost last: every loop/switch/labeled-block
  // enters with its labels (possibly none) so `break lbl`/`continue lbl`
  // can resolve to an enclosing entry — and so the finally backstop can
  // compare the TARGET's position, not just the innermost depth.
  const labelTargets: { kind: "loop" | "switch" | "block"; labels: string[] }[] = [];
  // Active try-with-finally regions: break/continue may not cross one, and
  // NO jump may leave a finally BODY (the frontend fences both; this is the
  // backstop). `return` crossing a region is modeled now (the backend's
  // pending-return path), so returns are legal in tryBody/catchBody but
  // still rejected inside finallyBody (they would replace a pending
  // completion). Each entry records the loop/switch depths (and the label
  // stack length) at region entry: a break whose target is at or below
  // them would cross the finally.
  const finallyRegions: { loopDepth: number; breakableDepth: number; labelLen: number }[] = [];
  let finallyBlockDepth = 0;

  function checkStmts(stmts: IrStmt[]): void {
    for (const s of stmts) checkStmt(s);
  }

  function checkLoopBody(stmts: IrStmt[], labels: string[] | undefined): void {
    loopDepth++;
    breakableDepth++;
    labelTargets.push({ kind: "loop", labels: labels ?? [] });
    checkStmts(stmts);
    labelTargets.pop();
    breakableDepth--;
    loopDepth--;
  }

  /** The innermost enclosing target carrying `label`, or null — plus its
   * index for the finally-region crossing check. */
  function labelTargetOf(label: string): { entry: (typeof labelTargets)[number]; index: number } | null {
    for (let i = labelTargets.length - 1; i >= 0; i--) {
      if (labelTargets[i]!.labels.includes(label)) return { entry: labelTargets[i]!, index: i };
    }
    return null;
  }

  function checkStmt(s: IrStmt): void {
    switch (s.kind) {
      case "varDecl": {
        const local = locals.get(s.localId);
        if (!local) err(`varDecl of undeclared local "${s.localId}"`, s.loc);
        // Catch bindings are introduced by tryCatch alone.
        if (local?.type.kind === "caught") err(`varDecl of caught-typed local "${s.localId}"`, s.loc);
        if (s.init === null) {
          // Declared, uninitialized: reads before assignment are impossible
          // (tsc TS2454); an uninitialized immutable local is nonsense —
          // EXCEPT a TDZ const (forward-captured): its box is allocated
          // empty at scope entry and the source declaration assigns once.
          if (local && !local.mutable && !local.tdz) {
            err(`varDecl "${local.name}" has no init but is immutable`, s.loc);
          }
          break;
        }
        checkExpr(s.init);
        if (local) expectType(s.init, local.type, `varDecl "${local.name}" init`);
        break;
      }
      case "assign": {
        const binding = locals.get(s.localId) ?? globals.get(s.localId);
        if (!binding) err(`assign to undeclared local/global "${s.localId}"`, s.loc);
        // Global initialization happens via assign inside %init functions,
        // so a const global legitimately receives exactly one assign there;
        // tsc rejects user reassignment of consts, and the lowerer only
        // emits the init-time one. Locals keep the strict check — except a
        // TDZ const, whose source declaration IS an assign into the
        // scope-entry box (tsc rejects user reassignment there too).
        else if (!binding.mutable && locals.has(s.localId) && !("tdz" in binding && binding.tdz)) {
          err(`assign to immutable local "${binding.name}"`, s.loc);
        }
        if (binding?.type.kind === "caught") {
          err(`assign to catch binding "${binding.name}" (frontend must reject)`, s.loc);
        }
        checkExpr(s.value);
        if (binding) expectType(s.value, binding.type, `assign "${binding.name}"`);
        break;
      }
      case "exprStmt":
        checkExpr(s.expr);
        break;
      case "if":
        checkExpr(s.cond);
        expectType(s.cond, BOOL, "if condition");
        checkStmts(s.then);
        if (s.else_) checkStmts(s.else_);
        break;
      case "while":
        checkExpr(s.cond);
        expectType(s.cond, BOOL, "while condition");
        checkLoopBody(s.body, s.labels);
        break;
      case "doWhile":
        checkExpr(s.cond);
        expectType(s.cond, BOOL, "do-while condition");
        checkLoopBody(s.body, s.labels);
        break;
      case "switch": {
        checkExpr(s.disc);
        const dk = s.disc.type.kind;
        if (dk !== "f64" && dk !== "string" && dk !== "bool") {
          err(`switch discriminant must be f64|string|bool, got ${dk}`, s.loc);
        }
        let defaults = 0;
        for (const c of s.cases) {
          if (c.test === null) {
            defaults++;
          } else {
            checkExpr(c.test);
            expectType(c.test, s.disc.type, "switch case test");
          }
          // Case bodies: `break` binds here, `continue` does not.
          breakableDepth++;
          labelTargets.push({ kind: "switch", labels: s.labels ?? [] });
          checkStmts(c.body);
          labelTargets.pop();
          breakableDepth--;
        }
        if (defaults > 1) err(`switch has ${defaults} default clauses`, s.loc);
        break;
      }
      case "for":
        if (s.init) checkStmt(s.init);
        if (s.cond) {
          checkExpr(s.cond);
          expectType(s.cond, BOOL, "for condition");
        }
        if (s.update) checkStmt(s.update);
        checkLoopBody(s.body, s.labels);
        break;
      case "arraySet": {
        checkExpr(s.arr);
        checkExpr(s.index);
        checkExpr(s.value);
        expectType(s.index, F64, "arraySet index");
        if (s.arr.type.kind !== "array") {
          err(`arraySet on non-array ${s.arr.type.kind}`, s.loc);
        } else {
          expectType(s.value, s.arr.type.elem, "arraySet value");
          if (s.holeGrow && s.arr.type.elem.kind !== "f64") err(`arraySet holeGrow over ${s.arr.type.elem.kind} elements`, s.loc);
        }
        break;
      }
      case "arrayClear": {
        // The tombstone write. No value node: the ABSENT slot value is the
        // element type's, and only refcounted elements have one — a scalar
        // slot's zero would read 0/false where the hole reads undefined,
        // and the dyn/union kinds carry a real null/undefined VALUE, so
        // they take the ordinary arraySet instead.
        checkExpr(s.arr);
        checkExpr(s.index);
        expectType(s.index, F64, "arrayClear index");
        if (s.arr.type.kind !== "array") {
          err(`arrayClear on non-array ${s.arr.type.kind}`, s.loc);
        } else if (!isRefCounted(s.arr.type.elem)) {
          err(`arrayClear over ${s.arr.type.elem.kind} elements (no absent value)`, s.loc);
        }
        break;
      }
      case "bytesSet": {
        checkExpr(s.arr);
        checkExpr(s.index);
        checkExpr(s.value);
        expectType(s.index, F64, "bytesSet index");
        if (s.arr.type.kind !== "bytes") {
          err(`bytesSet on non-bytes ${s.arr.type.kind}`, s.loc);
        } else {
          expectType(s.value, bytesValueType(s.arr.type.elem), "bytesSet value");
        }
        break;
      }
      case "ordNote":
        checkExpr(s.obj);
        break;
      case "fieldSet": {
        checkExpr(s.obj);
        checkExpr(s.value);
        const cls = classes.get(s.className);
        const field = cls?.fields.find((f) => f.name === s.field);
        if (!cls) err(`fieldSet on undeclared class "${s.className}"`, s.loc);
        else if (!field) err(`class ${s.className} has no field "${s.field}"`, s.loc);
        else {
          expectType(s.obj, { kind: "object", className: s.className }, "fieldSet receiver");
          expectType(s.value, field.type, `fieldSet ${s.className}.${s.field}`);
        }
        break;
      }
      case "recordSet": {
        checkExpr(s.obj);
        checkExpr(s.value);
        const shape = records.get(s.shapeId);
        const field = shape?.fields.find((f) => f.name === s.field);
        if (!shape) err(`recordSet on undeclared shape "${s.shapeId}"`, s.loc);
        else if (!field) err(`shape ${s.shapeId} has no field "${s.field}"`, s.loc);
        else {
          expectType(s.obj, { kind: "record", shapeId: s.shapeId }, "recordSet receiver");
          expectType(s.value, field.type, `recordSet ${s.shapeId}.${s.field}`);
        }
        break;
      }
      case "recordKeyDelete": {
        checkExpr(s.obj);
        checkExpr(s.key);
        const shape = records.get(s.shapeId);
        if (!shape) {
          err(`recordKeyDelete on undeclared shape "${s.shapeId}"`, s.loc);
          break;
        }
        if (!shape.indexValue || shape.fields.length > 0) {
          err(`recordKeyDelete on non-pure-index-signature shape ${s.shapeId}`, s.loc);
          break;
        }
        expectType(s.obj, { kind: "record", shapeId: s.shapeId }, "recordKeyDelete receiver");
        expectType(s.key, STRING, "recordKeyDelete key");
        break;
      }
      case "recordKeySet": {
        checkExpr(s.obj);
        checkExpr(s.key);
        checkExpr(s.value);
        const shape = records.get(s.shapeId);
        if (!shape) {
          err(`recordKeySet on undeclared shape "${s.shapeId}"`, s.loc);
          break;
        }
        if (s.dynFields) {
          if (shape.indexValue || s.overflowOnly) err(`recordKeySet dynFields on ${s.shapeId} needs a signature-free shape`, s.loc);
          expectType(s.obj, { kind: "record", shapeId: s.shapeId }, "recordKeySet receiver");
          expectType(s.key, STRING, "recordKeySet key");
          expectType(s.value, DYN, "recordKeySet value");
          break;
        }
        if (!shape.indexValue) {
          // Signature-free dispatch: every declared field shares ONE type
          // (the frontend's gate), the value IS that type, and a key miss
          // traps at runtime — so overflowOnly writes cannot exist here.
          const common = shape.fields[0]?.type;
          if (!common || !shape.fields.every((f) => typeEquals(f.type, common))) {
            err(`recordKeySet on non-index-signature shape ${s.shapeId} without one shared field type`, s.loc);
            break;
          }
          if (s.overflowOnly) {
            err(`recordKeySet overflowOnly on signature-free shape ${s.shapeId}`, s.loc);
          }
          expectType(s.obj, { kind: "record", shapeId: s.shapeId }, "recordKeySet receiver");
          expectType(s.key, STRING, "recordKeySet key");
          expectType(s.value, common, "recordKeySet value");
          break;
        }
        expectType(s.obj, { kind: "record", shapeId: s.shapeId }, "recordKeySet receiver");
        expectType(s.key, STRING, "recordKeySet key");
        expectType(s.value, shape.indexValue, "recordKeySet value");
        // A dyn value validates against declared fields at runtime; typed
        // values need every declared field to BE the index-value type (the
        // write-through stores directly). overflowOnly writes (a literal
        // key naming no declared field) never collide and skip the check.
        if (
          !s.overflowOnly &&
          shape.indexValue.kind !== "dyn" &&
          !shape.fields.every((f) => typeEquals(f.type, shape.indexValue!))
        ) {
          err(`recordKeySet on ${s.shapeId}: declared fields differ from the index-value type`, s.loc);
        }
        break;
      }
      case "forOf": {
        const local = locals.get(s.localId);
        if (!local) err(`forOf with undeclared local "${s.localId}"`, s.loc);
        checkExpr(s.iterable);
        if (s.iterable.type.kind !== "array") {
          err(`forOf over non-array ${s.iterable.type.kind}`, s.loc);
        } else if (local && !typeEquals(local.type, s.iterable.type.elem)) {
          err(
            `forOf local "${local.name}" type ${local.type.kind} != element ${s.iterable.type.elem.kind}`,
            s.loc,
          );
        }
        checkLoopBody(s.body, s.labels);
        break;
      }
      case "block":
        if (s.labels !== undefined) {
          // A labeled block is a break-only jump target.
          labelTargets.push({ kind: "block", labels: s.labels });
          checkStmts(s.body);
          labelTargets.pop();
        } else {
          checkStmts(s.body);
        }
        break;
      case "throw":
        checkExpr(s.value);
        // dyn throws are allowed: the dyn node rides the REF cell arm by
        // reference (the JS-lane `throw err` of a dyn argument).
        if (s.value.type.kind === "void" || s.value.type.kind === "caught") {
          err(`throw of a ${s.value.type.kind} value`, s.loc);
        }
        break;
      case "runtimeFence":
        // A coded runtime throw: carries only its message/code.
        if (s.message.length === 0) err(`runtimeFence with an empty message`, s.loc);
        break;
      case "rethrow": {
        // `throw e` of a catch binding: re-raises the saved snapshot.
        const local = locals.get(s.localId);
        if (!local) err(`rethrow of undeclared local "${s.localId}"`, s.loc);
        else if (local.type.kind !== "caught") {
          err(`rethrow of non-caught local "${s.localId}" (${local.type.kind})`, s.loc);
        }
        break;
      }
      case "tryCatch": {
        if (s.catchBody === null && s.finallyBody === null) {
          err(`tryCatch with neither catch nor finally`, s.loc);
        }
        if (s.catchLocalId !== null) {
          const cl = locals.get(s.catchLocalId);
          if (!cl) err(`tryCatch catch binding "${s.catchLocalId}" has no local entry`, s.loc);
          else if (cl.type.kind !== "caught") {
            err(`tryCatch catch binding "${s.catchLocalId}" is ${cl.type.kind}, not caught`, s.loc);
          }
          if (s.catchBody === null) {
            err(`tryCatch catch binding without a catch body`, s.loc);
          }
        }
        const guarded = s.finallyBody !== null;
        if (guarded) finallyRegions.push({ loopDepth, breakableDepth, labelLen: labelTargets.length });
        checkStmts(s.tryBody);
        if (s.catchBody) checkStmts(s.catchBody);
        if (s.finallyBody) {
          finallyBlockDepth++;
          checkStmts(s.finallyBody);
          finallyBlockDepth--;
        }
        if (guarded) finallyRegions.pop();
        break;
      }
      case "break": {
        const region = finallyRegions[finallyRegions.length - 1];
        if (s.label !== undefined) {
          const target = labelTargetOf(s.label);
          if (!target) err(`break to unknown label "${s.label}"`, s.loc);
          else if (region && target.index < region.labelLen) {
            err(`labeled break crossing a finally block (frontend must reject)`, s.loc);
          }
          break;
        }
        if (breakableDepth === 0) err(`break outside a loop or switch`, s.loc);
        if (region && breakableDepth <= region.breakableDepth) {
          err(`break crossing a finally block (frontend must reject)`, s.loc);
        }
        break;
      }
      case "continue": {
        const region = finallyRegions[finallyRegions.length - 1];
        if (s.label !== undefined) {
          const target = labelTargetOf(s.label);
          if (!target) err(`continue to unknown label "${s.label}"`, s.loc);
          else if (target.entry.kind !== "loop") {
            err(`continue to non-loop label "${s.label}"`, s.loc);
          } else if (region && target.index < region.labelLen) {
            err(`labeled continue crossing a finally block (frontend must reject)`, s.loc);
          }
          break;
        }
        if (loopDepth === 0) err(`continue outside a loop`, s.loc);
        if (region && loopDepth <= region.loopDepth) {
          err(`continue crossing a finally block (frontend must reject)`, s.loc);
        }
        break;
      }
      case "return":
        // Crossing OUT of a try/catch body guarded by a finally is modeled
        // (the backend's pending-return path); a return inside the finally
        // BODY itself is not (it would replace a pending completion).
        if (finallyBlockDepth > 0) {
          err(`return inside a finally body (frontend must reject)`, s.loc);
        }
        if (s.value) {
          checkExpr(s.value);
          expectType(s.value, fn.returnType, "return value");
        } else if (!typeEquals(fn.returnType, VOID)) {
          err(`bare return in non-void function`, s.loc);
        }
        break;
      default: {
        const _exhaustive: never = s;
        void _exhaustive;
      }
    }
  }

  checkStmts(fn.body);

  if (!typeEquals(fn.returnType, VOID) && !alwaysReturns(fn.body, unions)) {
    err(`non-void function may complete without returning`, fn.loc);
  }
}

/** Conservative "all paths return" — mirrors what tsc already guarantees. */
function alwaysReturns(stmts: IrStmt[], unions: Map<string, IrUnionDef>): boolean {
  for (const s of stmts) {
    switch (s.kind) {
      case "return":
        return true;
      case "throw":
      case "rethrow":
      case "runtimeFence":
        // Terminates the path like return: control unwinds (to a handler or
        // out of the function), never falling off the end. tsc agrees —
        // `function f(): T { throw x; }` typechecks without a return.
        return true;
      case "exprStmt":
        // process.exit never returns (fflush + _Exit): the path terminates
        // like a throw. Mirrors tsc's own never-based reachability, which
        // accepted the function without a trailing return — the
        // parseAsync().catch entry handler ends exactly this way.
        if (s.expr.kind === "libCall" && (s.expr.fn === "process.exit" || s.expr.fn === "process.exitDefault" || s.expr.fn === "process.exitDyn")) return true;
        break;
      case "tryCatch":
        // Normal completion requires the try body to complete normally (and
        // the catch, when the try raised) — if both always terminate, so
        // does the whole statement. Without a catch, an exception keeps
        // propagating (never a normal completion), so the try body alone
        // decides. A finally that always terminates (throw) also decides.
        if (
          alwaysReturns(s.tryBody, unions) &&
          (s.catchBody === null || alwaysReturns(s.catchBody, unions))
        ) {
          return true;
        }
        if (s.finallyBody && alwaysReturns(s.finallyBody, unions)) return true;
        break;
      case "if":
        if (s.else_ && alwaysReturns(s.then, unions) && alwaysReturns(s.else_, unions)) return true;
        break;
      case "while":
        // `while (true)` with no break never completes normally (tsc treats
        // it the same way), so anything after it is unreachable.
        if (s.cond.kind === "boolLit" && s.cond.value && !containsBreak(s.body)) return true;
        break;
      case "for":
        // `for (;;)` — no condition, or a literal-true one — with no break
        // never completes normally either (the walk-up-until-root idiom:
        // every exit is a return).
        if (
          (s.cond === null || (s.cond.kind === "boolLit" && s.cond.value)) &&
          !containsBreak(s.body)
        ) {
          return true;
        }
        break;
      case "block":
        if (alwaysReturns(s.body, unions)) return true;
        break;
      case "doWhile":
        // The body runs at least once: if it returns on all paths, so does
        // the loop. `do {} while (true)` with no break never completes.
        if (alwaysReturns(s.body, unions)) return true;
        if (s.cond.kind === "boolLit" && s.cond.value && !containsBreak(s.body)) return true;
        break;
      case "switch": {
        // A switch always returns when no case body ever breaks out, every
        // possible entry point (any case) reaches a return, and dispatch
        // cannot miss every case: either a default exists, or the switch is
        // an EXHAUSTIVE discriminant switch — the discriminant is a
        // `unionDisc` over a union with N arms, every test is a distinct
        // literal, and there are at least N of them. (At least: several
        // discriminant VALUES can share one deduped IR arm, e.g.
        // `{op: 0; a} | {op: 2; a}` is one record shape.) The real
        // exhaustiveness guarantee is tsc's — it accepted the function
        // without a trailing return (trust-the-checker, like narrowing
        // itself); this condition only keeps hand-written IR conservative.
        // With no switch-level breaks, execution from case i runs bodies
        // i..end as a straight line — check that flattened suffix.
        const hasDefault = s.cases.some((c) => c.test === null);
        const literalTests = s.cases.map((c) => c.test).filter(
          (t): t is IrExpr & { kind: "numLit" | "strLit" | "boolLit" } =>
            t !== null && (t.kind === "numLit" || t.kind === "strLit" || t.kind === "boolLit"),
        );
        const distinct = new Set(literalTests.map((t) => `${t.kind}:${String(t.value)}`));
        const exhaustive =
          !hasDefault &&
          s.disc.kind === "unionDisc" &&
          literalTests.length === s.cases.length &&
          distinct.size === s.cases.length &&
          s.cases.length >= (unions.get(s.disc.unionId)?.arms.length ?? Infinity);
        if (!hasDefault && !exhaustive) break;
        if (s.cases.some((c) => containsBreak(c.body))) break;
        const bodies = s.cases.map((c) => c.body);
        const everyEntryReturns = bodies.every((_, i) =>
          alwaysReturns(bodies.slice(i).flat(), unions),
        );
        if (everyEntryReturns) return true;
        break;
      }
      default:
        break;
    }
  }
  return false;
}

/** Break at this level (not inside a nested loop or switch, whose bodies
 * own their breaks). */
function containsBreak(stmts: IrStmt[]): boolean {
  for (const s of stmts) {
    switch (s.kind) {
      case "break":
        return true;
      case "if":
        if (containsBreak(s.then) || (s.else_ && containsBreak(s.else_))) return true;
        break;
      case "block":
        if (containsBreak(s.body)) return true;
        break;
      case "tryCatch":
        // Plain try/catch does not capture breaks — a break inside binds to
        // the enclosing loop/switch (finally-crossing jumps are rejected
        // upstream, so reachable IR only has these in plain try/catch).
        if (
          containsBreak(s.tryBody) ||
          (s.catchBody !== null && containsBreak(s.catchBody)) ||
          (s.finallyBody !== null && containsBreak(s.finallyBody))
        ) {
          return true;
        }
        break;
      default:
        break; // while/for/doWhile/switch bodies own their breaks
    }
  }
  return false;
}
