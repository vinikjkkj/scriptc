/* Diagnostic codes live in ONE registry. Message strings are never inlined
 * at rejection sites — every "not supported yet" the compiler can produce is
 * enumerable here, which is the seed of the future coverage report
 * ("N constructs prevented static compilation, grouped by code").
 *
 * Code bands:
 *   SC0xxx  preflight gates: TypeScript errors passed through (SC0001),
 *            project-config incompatibilities (SC0002), malformed imported
 *            JSON modules (SC0003), and upstream tsgo checker panics
 *            surfaced as source-anchored diagnostics (SC0004)
 *   SC1xxx  supported-TypeScript-not-yet: valid TS outside the current subset
 *   SC2xxx  scriptc type rules (types we cannot compile yet)
 *   SC3xxx  backend coverage: the program is compilable (the C backend
 *            builds it) but the selected alternate backend's tier does not
 *            include some IR construct yet (SC3001 — the LLVM backend's
 *            refusal, minted in index.ts from LlvmUnsupportedError)
 *   SC4xxx  library-mode/profile refusals (the library-emission mode): profile
 *            malformed (SC4001), export unresolved (SC4002), unmappable
 *            signature (SC4003), async/generator export (SC4004), the
 *            async_free graph requirement (SC4005), island/dynamic on the
 *            library path (SC4006), generic export signatures (SC4007),
 *            contract-sidecar projection (SC4009), multi-site type
 *            declarations feeding a tabled type (SC4010), conditional/
 *            mapped types producing a tabled type (SC4011), the
 *            inbound-bytes host-contract runtime trap (SC4012 — a
 *            structured trap-teaching code, not a refusal), the
 *            runtime detected-trap family SC4013–SC4019 (RUNTIME codes
 *            like SC4012, classified by the library trap funnel —
 *            LIB_RUNTIME_TRAP_CODES below), and npm packages a library
 *            graph imports that fail the npm-static eligibility bar
 *            (SC4020 — static-or-refuse; eligible packages compile
 *            statically instead), the ask-5 determinism fence
 *            denial (SC4008 — a profile-fenced manifest surface reached
 *            by the compiled library module graph), and the ask-4
 *            integer-boundary refusals — one code per failed obligation,
 *            the catch-all-split convention (distinct user stories get
 *            distinct codes): representability (SC4021 — the literal's
 *            source spelling does not round-trip f64), wholeness
 *            (SC4022 — may-be-NaN or may-be-fractional at a declared
 *            i64/u64 slot), and range (SC4023 — the proven interval does
 *            not fit ±(2^53 − 1), or is negative at a u64 slot)
 *   SC5xxx  native FFI: malformed manifests (SC5001), a configured
 *            binding that is not an ambient function declaration
 *            (SC5002), and a TypeScript signature that does not match its
 *            declared native ABI classes (SC5003), and native toolchain
 *            failures while applying a valid profile (SC5004)
 *   SC6xxx  ADVICE: the program compiles, and something about what it
 *            compiles TO is worth saying anyway. The band exists because
 *            every other code here is fatal by construction — a refusal
 *            stops the build, which for a construct that merely LOSES
 *            something is a cure worse than the disease. An SC6xxx
 *            never reaches `diagnostics`; it rides its own list and can
 *            never fail a build. SC6001 — a double
 *            type assertion whose target shape drops members the source
 *            value carries. SC6002 — a record materialised out of a
 *            dynamic value, then enumerated. SC6003 — a class instance
 *            projected into a shape that mixes methods with data, where a
 *            method of the class writes one of the copied data fields.
 *            SC6004 — a record flowing into a different shape, where the
 *            copy that flow compiles to is possibly observable.
 *   SC9xxx  internal compiler errors (still source-anchored)
 */
import type { SrcLoc } from "../ir/nodes.js";
import { npmStaticOriginalLineCount } from "../frontend/npm-static.js";

/** The `file:line` a coded runtime throw carries in its baked message.
 *
 * Normally that is exactly the source location. But --npm-static SERVES a
 * REWRITTEN text to the checker and the lowering: recognized export plumbing
 * is space-padded in place (so every original line survives) and one
 * canonical export table is APPENDED at the tail. A fence inside that table
 * therefore cites a line the file on disk does not have -- measured, a fence
 * cited `argo-codec/dist/cjs/index.js:19` for a file that is 17 lines long,
 * and a reader chasing it concludes the census is broken rather than that the
 * statement is compiler-generated. Name the artifact instead. */
export function fenceLocationText(file: string, line1: number): string {
  const originalLines = npmStaticOriginalLineCount(file);
  // SCRIPTC_FENCELOC_TRACE: every location this helper renders, with the
  // line count it judged against. `null` means the file was NOT rewritten
  // (argo-codec: decode.js, wire.js and buf.js are served untouched — only
  // encode.js and index.js get a table), so its lines are the file's own
  // and no qualifier is owed. Without this the check can only say "yes":
  // a call site that never reaches here looks exactly like a file that
  // needed no qualifier, and two such sites were missed that way.
  if (process.env["SCRIPTC_FENCELOC_TRACE"] === "1") {
    process.stderr.write(`[fenceloc] ${file}:${line1} originalLines=${String(originalLines)}\n`);
  }
  if (originalLines !== null && line1 > originalLines) {
    return (
      `${file}:${line1} (in the export table --npm-static appends; ` +
      `the file on disk is ${originalLines} lines)`
    );
  }
  return `${file}:${line1}`;
}

/* Internal prioritization buckets. NEVER rendered to users — user-facing
 * output says only what is and isn't supported (plus hints); scheduling is
 * maintainer business. Used to order blockers in the coverage report. */
export type Milestone = "M1" | "M2" | "M3" | "M4" | "M5" | "later";

export interface ScrDiagnostic {
  code: `SC${number}`;
  message: string;
  loc: SrcLoc;
  milestone?: Milestone;
  hint?: string;
  /** Embedder-authored guidance riding a refusal (the ask-5 teaching
   * surface): rendered as its own visibly-attributed trailing line, so the
   * tool's message and hint stay the tool's and the profile's text is
   * recognizably the profile's. Only library-mode refusals carry one —
   * the text always arrives prefixed `from the '<profile name>' profile:`. */
  note?: string;
  /** The installed package an SC2013 refusal is about: its site is in the user's own file, so the location does not say. */
  npmPackage?: string;
  /** ADVICE rather than a refusal (the SC6xxx band). The compiler
   * compiled the construct; this says something true about what it
   * compiled to that the source does not show.
   *
   * The distinction is structural, not cosmetic: an advisory is carried
   * on its OWN list from the lowerer outward (LowerResult.advisories) and
   * never enters `diagnostics`, so it cannot make `module` null and
   * cannot be counted as an error by anything downstream. The field is
   * here so the type says what the value is; the LIST is what enforces
   * it. Nothing may promote an advisory into `diagnostics`. */
  severity?: "advice";
}

/* ── SC6xxx: advice ───────────────────────────────────────────────────── */

/** How much of a TYPE render an advisory message may carry. A real
 * program's inferred types run to thousands of characters (zapo's message
 * event renders at ~5 000), and a diagnostic that long buries its own
 * hint. Past this the render is DROPPED, not truncated: a half-printed
 * type reads as a compiler bug. */
const TYPE_RENDER_BUDGET = 160;

/** SC6001 — `x as unknown as T` where the source's shape carries members
 * `T` does not name.
 *
 * WHAT IT USED TO SAY, AND WHY IT NO LONGER SAYS IT. scriptc's records are
 * CLOSED (a monomorphic struct with exactly the fields its shape declares),
 * so the double assertion is a reshape; the members `T` does not name used
 * to have nowhere to live and were DROPPED, which JavaScript never does.
 * The OVERFLOW GRANT (frontend/types.ts, overflowShapeKeys) gives such a
 * destination shape a `dyn` overflow portion, so the reshape CAPTURES them
 * and `JSON.stringify` / `Object.keys` answer what Node answers. The
 * divergence this rule was written to report is gone, so the rule no
 * longer reports one.
 *
 * WHAT IT SAYS NOW, and why it is still worth one line. The members are no
 * longer in the value's STRUCT: they are runtime entries in an overflow
 * map. Two consequences the author cannot see from the source text — a
 * widening back to a type that names one reads it through a CHECKED
 * extraction (it throws where the value genuinely does not carry the key,
 * instead of quietly producing undefined the way JS would), and the
 * destination shape pays an overflow pointer on every value of it,
 * everywhere in the program, not only at the cast.
 *
 * It is advice and not a refusal on purpose. Refusing would be worse than
 * anything it reports: a `push(e as unknown as T)` inside a message handler
 * would stop building at all. */
export function assertionOverflowsMembersDiag(
  dropped: string[],
  sourceType: string,
  targetType: string,
  loc: SrcLoc,
): ScrDiagnostic {
  const list = dropped.map((d) => `'${d}'`).join(", ");
  const one = dropped.length === 1;
  // The DROPPED MEMBERS are the information; the two type renders are
  // context, and on a real program either of them can be five thousand
  // characters of nested protobuf. A message nobody can read is not a
  // message, so a render over the budget is dropped rather than truncated
  // — a half-printed type reads as a compiler bug, and the member list
  // above it already says everything the reader has to act on.
  const brief = (t: string): string | null => (t.length <= TYPE_RENDER_BUDGET ? t : null);
  const src = brief(sourceType);
  const dst = brief(targetType);
  return {
    code: "SC6001",
    severity: "advice",
    message:
      `this assertion moves ${one ? "the member" : "the members"} ${list} into an OVERFLOW STORE: ` +
      `${src !== null ? `'${src}'` : "the value's type"} carries ${one ? "it" : "them"} and ` +
      `the asserted type ${dst !== null ? `'${dst}'` : "it is asserted to"} does not name ` +
      `${one ? "it" : "them"}`,
    loc,
    hint:
      "scriptc records are closed — a record value holds exactly the members its type names — so " +
      "'as unknown as T' RESHAPES rather than relabels, and the reshape is a COPY. WHAT IS " +
      "PRESERVED: the unnamed members are no longer dropped — the destination shape is granted " +
      "an overflow portion and they ride in it, so JSON.stringify and Object.keys report them " +
      "exactly as JavaScript does. WHAT IS NOT: the asserted value is a DIFFERENT OBJECT. " +
      "JavaScript's assertion is the identity, so one object answers to both names; the copy " +
      "gives two, and they diverge in both directions — a write through the asserted value " +
      "leaves the original at its old value, and a write to the original is invisible through " +
      "the assertion. Read and write through the original's own type if the two names have to " +
      "agree. Two further consequences: widening back to a type that NAMES one of the moved " +
      "members reads it through a run-time checked extraction (it throws if the value really " +
      "has no such key), and every value of the destination shape carries an overflow pointer " +
      "whose map its constructor allocates — a second heap allocation per instance, everywhere " +
      "in the program and not only at the cast. Name them on the asserted type if you want " +
      "them in the struct",
  };
}

/** SC6002 — a record materialised out of a DYNAMIC value, then enumerated.
 *
 * The check is width-TOLERANT (undeclared keys are never examined), so the
 * value that comes out carries exactly the shape's members — while JS's
 * object carries the keys the source really had, in the order it really had
 * them. Both the SET and the ORDER are run-time facts, and this is the one
 * place the compiler can see that it is about to answer them from a static
 * table.
 *
 * THE SET IS NOW CARRIED, THE ORDER IS NOT. IrRecordShape.ownmask gives a
 * record materialised at a crossing a hidden per-instance own-key mask,
 * written from the source object's own enumerable members, so
 * Object.keys/hasOwn/JSON/the record→dyn walker report the keys the value
 * really had. What no struct carries is their ORDER: a record enumerates in
 * its shape's declaredOrder, and JS enumerates in the source object's
 * insertion order. This advice is that residue — it is right whenever the
 * dynamic source's keys happened to arrive in declaration order, which is
 * most JSON, and it cannot be checked at compile time.
 *
 * IT IS ADVICE AND NOT A REFUSAL, measured rather than assumed. Refusing
 * would refuse the ordinary `JSON.parse(s) as T` followed by
 * `JSON.stringify(t)` — seven of the first fifteen corpus programs
 * compiled, every one of them the JSON family, and all of them GREEN
 * against Node because their JSON text happens to be in the declared
 * order. A cast whose source order the compiler cannot see is POSSIBLY
 * wrong, never provably so; the two constructions that ARE provably wrong
 * (a width copy that ends keys, a literal spelled another way) refuse
 * instead. */
export function keyOrderFromDynamicDiag(surface: string, detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC6002",
    severity: "advice",
    message:
      `${surface} answers this value's own keys in its SHAPE's declared ORDER, and the value was built out of a dynamic one`,
    loc,
    hint:
      detail +
      ". The SET of own keys is carried per instance now — a record built at a crossing " +
      "records which members the dynamic source really had — but their ORDER is the shape's " +
      "declared order, because a record is a monomorphic struct and the order is not stored " +
      "anywhere. That is what JavaScript reports only when the dynamic source really carried " +
      "its keys in that order — read the fields you need instead of enumerating if the source " +
      "order is not yours to control",
  };
}

/** SC6002 for the OTHER way a record's own-key order can be a run-time
 * fact: not a dynamic source materialised at a cast, but a fill through a
 * KEY the program computes — `for (const k of order) view[k] = ...`.
 *
 * Where the key's source is one the walk can name (a record's enumeration,
 * a literal array of literal-typed elements) the fill order is a fact and
 * gets an answer, not an advice: reconcileKeyOrders re-picks declaredOrder
 * to it and every surface reads Node's own answer, and a fill that
 * PROVABLY disagrees with an order the shape cannot give up refuses. This
 * is the residue — a key sequence that exists only at run time. Refusing it
 * is what the withdrawn fence did, and it refused tests/corpus/7793, a
 * program that answers exactly what Node answers; saying nothing is what
 * shipped the wrong object. Possibly-wrong gets advice, which is the same
 * stance the crossing half takes for the same reason. */
export function keyOrderFromRuntimeFillDiag(surface: string, detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC6002",
    severity: "advice",
    message:
      `${surface} answers this value's own keys in its SHAPE's declared ORDER, and this program fills it through a computed KEY`,
    loc,
    hint:
      detail +
      ". A record is a monomorphic struct: the SET of its own keys is carried per instance, " +
      "and their ORDER is the shape's, because no per-instance order is stored anywhere. " +
      "Where the compiler can name the sequence a fill uses it re-picks the shape's order to " +
      "match, so `for (const [k] of Object.entries(SOURCE))` and a fill over a literal array of " +
      "key names both answer exactly what Node answers. This one it cannot name — spell the key " +
      "sequence at the fill site, or read the fields you need instead of enumerating",
  };
}

/** SC6003 — a class instance projected into a record shape that mixes
 * METHODS with DATA, where a method of that class WRITES one of the data
 * fields. The projection is then half alias and half snapshot, through one
 * reference:
 *
 *     interface View { n: number; bump(): void }
 *     class C { n = 0; bump(): void { this.n++; } }
 *     function through(v: View): string { v.bump(); return String(v.n); }
 *     through(new C())        // Node: 1        scriptc: 0
 *
 * The method-named field is a closure bound to the LIVE instance (the
 * witness-record stance — a call through it is a call on the object, which
 * is what makes `2685`'s shared state right), and the data field rides the
 * width-lift COPY taken at the projection (the documented width stance,
 * limitations/page.mdx: "mutations through the narrower reference are
 * invisible to the original"). Each half is defensible alone. Together they
 * give one value two identities: the call reaches the object and the read
 * does not.
 *
 * IT IS ADVICE AND NOT A REFUSAL, and the reason is measured rather than
 * assumed. A record is a monomorphic struct: a data field is storage at a
 * fixed offset, so making the read alias would need the target SHAPE to
 * carry an accessor slot — and accessor-carrying shapes are deliberately
 * neither JSON-safe nor dyn-convertible (accessorSlotProp), so arming an
 * interface's shape because one class projects into it would fence
 * JSON.stringify and Object.keys for every value of that interface. The
 * other direction, refusing the projection, refuses mainstream TypeScript:
 * "pass an object with state and methods behind an interface" is the
 * pattern, and it costs two green corpus programs (3771, 3813) outright.
 * So the compiler says what it is about to do, names the fields, and does
 * it — the SC6002 stance for a construction that is possibly, not
 * provably, observed.
 *
 * The condition is the one that makes the projection a lie about ITSELF: a
 * non-constructor member of the class (or of a base) assigns to a copied
 * field. Constructor writes run before the projection and are excluded. An
 * outside write to the source (`c.n = 5` after the projection) is NOT this
 * — that is the documented width stance and a record source diverges the
 * same way. */
export function projectionCopiesAMutatedFieldDiag(
  className: string,
  fields: string[],
  loc: SrcLoc,
): ScrDiagnostic {
  const list = fields.map((f) => `'${f}'`).join(", ");
  const one = fields.length === 1;
  return {
    code: "SC6003",
    severity: "advice",
    message:
      `this projection of '${className}' COPIES ${one ? "the field" : "the fields"} ${list}, and a ` +
      `method of '${className}' writes ${one ? "it" : "them"}`,
    loc,
    hint:
      "the target shape names both methods and data, so the projected record binds the methods to " +
      "the live instance while the data rides a copy taken here — a call through the projection " +
      "reaches the object and a read of one of these fields does not, so the two disagree after " +
      "the first such call (JavaScript has one object and one answer). Read the field through the " +
      "instance's own type, or return the value the method computed, if the reads have to see the " +
      "writes",
  };
}

/** SC6001, the OTHER half — the destination the grant DECLINED, so the
 * members really are dropped and the original divergence stands. One rule
 * declines so far: an ARRAY-INDEX-like member cannot ride in the overflow,
 * because JavaScript lists integer keys FIRST across the whole object and
 * the overflow walk emits them LAST (see overflowShapeKeysDenied). Refusing
 * the grant there is the only answer that is not a NEW wrong answer, and
 * this message is the one that was true before the grant existed. */
export function assertionDropsMembersDiag(
  dropped: string[],
  sourceType: string,
  targetType: string,
  loc: SrcLoc,
): ScrDiagnostic {
  const list = dropped.map((d) => `'${d}'`).join(", ");
  const one = dropped.length === 1;
  const brief = (t: string): string | null => (t.length <= TYPE_RENDER_BUDGET ? t : null);
  const src = brief(sourceType);
  const dst = brief(targetType);
  return {
    code: "SC6001",
    severity: "advice",
    message:
      `this assertion DROPS ${one ? "the member" : "the members"} ${list}: ` +
      `${src !== null ? `'${src}'` : "the value's type"} carries ${one ? "it" : "them"} and ` +
      `the asserted type ${dst !== null ? `'${dst}'` : "it is asserted to"} does not name ` +
      `${one ? "it" : "them"}`,
    loc,
    hint:
      "scriptc records are closed — a record value holds exactly the members its type names, so " +
      "'as unknown as T' reshapes rather than relabels. The unnamed members would normally ride in " +
      "an overflow store, but at least one of these is an ARRAY-INDEX-like key, and JavaScript " +
      "lists those first across the whole object while the overflow store can only append — so " +
      "carrying them would answer Object.keys and JSON.stringify in the wrong ORDER. The reshape " +
      "is also a COPY, so the asserted value is a different object from the one asserted: a " +
      "write through either name is invisible to the other, where JavaScript has one object and " +
      "one answer. Name them on the asserted type (or keep the value at its original type) if " +
      "anything downstream reads them back or writes through either name",
  };
}

/** SC6004 — a record flowing into a DIFFERENT record shape. TypeScript's
 * width subtyping is a relabel: `const n: Narrow = wide` and `take(wide)`
 * hand the callee the very object the caller still names. scriptc's
 * records are monomorphic structs, so the flow compiles to `%rec.width.N`
 * — a fresh struct with the destination's fields copied across — and the
 * program ends up holding TWO objects where JavaScript has one:
 *
 *     interface A { a: number }
 *     interface B { a: number; b: number }
 *     const big: B = { a: 1, b: 2 }
 *     function take(x: A): A { return x }
 *     const n = take(big)
 *     n.a = 9;  console.log(big.a, n.a)     // Node: 9 9    scriptc: 1 9
 *
 * Two faces, and they are independent. The copy ENDS the members the
 * destination does not name (measured: 83 of the corpus's 232 width-copy
 * sites, 239 of zapo's 524). And it breaks object IDENTITY at every site,
 * including the ones that end nothing at all (the other 149 and 285) —
 * which is why neither a refusal aimed at dropped members nor the overflow
 * grant can see the larger half.
 *
 * IT IS ADVICE AND NOT A REFUSAL, for SC6003's reasons and one of its own.
 * Refusing walls mainstream TypeScript — 'pass a wider object where a
 * narrower type is declared' is the pattern, and it is 239 sites across 43
 * files in zapo alone. Making the flow ALIAS is not a lowering change: a
 * width copy exists only where the two layouts differ (identical field
 * lists intern to one shape), fields are sorted by name so the kept ones
 * are not a prefix, and a record value carries no shape tag to resolve the
 * offset — so an alias needs hidden classes, a fat pointer, or shape
 * unification, all of which are changes to the core value model.
 *
 * THE ADMISSION RULE, and it is deliberately over-eager rather than wrong.
 * Silent when the source is a LITERAL written at the flow: nothing else
 * can hold a reference to it, so the copy is unobservable (12% of corpus
 * sites, 13% of zapo's). Otherwise it speaks when the copy ends members,
 * or when the program writes one of the fields the copy carries across —
 * the same shape of test SC6003 applies to a class's own methods. */
export function recordWidthCopyDiag(
  dropped: string[],
  written: string[],
  sourceType: string,
  targetType: string,
  loc: SrcLoc,
): ScrDiagnostic {
  const brief = (t: string): string | null => (t.length <= TYPE_RENDER_BUDGET ? t : null);
  const src = brief(sourceType);
  const dst = brief(targetType);
  const names = (xs: string[]): string => xs.map((d) => `'${d}'`).join(", ");
  const ends =
    dropped.length > 0
      ? `ends ${dropped.length === 1 ? "the member" : "the members"} ${names(dropped)}`
      : null;
  const writes =
    written.length > 0
      ? `${written.length === 1 ? "the field" : "the fields"} ${names(written)} ${written.length === 1 ? "is" : "are"} written somewhere in this program`
      : null;
  return {
    code: "SC6004",
    severity: "advice",
    message:
      `this flow COPIES the record into a different shape` +
      (src !== null && dst !== null ? ` ('${src}' into '${dst}')` : "") +
      (ends !== null ? `, and the copy ${ends}` : "") +
      (writes !== null ? `${ends !== null ? "; " : ", and "}${writes}` : ""),
    loc,
    hint:
      "TypeScript's width subtyping is a relabel — the callee gets the very object the caller " +
      "still names — but scriptc records are monomorphic structs, so a flow between two shapes " +
      "compiles to a field-by-field COPY and the program then holds two objects where " +
      "JavaScript has one. A write through either name is invisible to the other, and any " +
      "member the destination shape does not name is not on the copy at all. Keep the value at " +
      "its own type, or name the members you need on the destination type, if the two have to " +
      "agree",
  };
}

/** SC6005 — a typed emitter listener that has NO erased twin. A dynamic emit (emit.apply, a spread, a call with runtime arguments) can reach the listener with a
 * value outside its declared parameter types; Node simply passes the value, while the typed body behind the checked-dynamic boundary throws a TypeError. The
 * erased twin (emitter-twin.ts) runs the same body over `any` parameters and answers exactly, so a listener without one is a place where the compiled program can
 * differ from Node on a payload the declared types do not describe. ADVICE, not a refusal: a program whose payloads match the declared types is exact. */
export function twinMissingAdvice(why: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC6005",
    severity: "advice",
    message: `this typed emitter listener has no erased twin (${why})`,
    loc,
    hint:
      "a dynamic emit can hand this listener a value outside its declared parameter types; Node passes it through, but here the typed body throws a TypeError at the " +
      "checked boundary. The program is exact for payloads that match the declared types. Declare the parameters with the widest type the payload can have to avoid the boundary",
  };
}

/** SC6006 — a module's export that has no untyped value: the namespace object (`await import()`, `import * as` passed on) holds a
 * function that THROWS when called in its place. A static import of the same name is unaffected. */
export function namespaceExportStubAdvice(name: string, module: string, why: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC6006",
    severity: "advice",
    message: `the '${name}' export of ${module} throws when called through its namespace value: ${why}`,
    loc,
    hint: "import it by name where the program calls it; through the namespace value the call raises an SC1090 error at run time",
  };
}

/* ── SC5xxx: native FFI ───────────────────────────────────────────────── */

/** SC5001 — the outbound native-FFI manifest is malformed or unreadable. */
export function ffiProfileDiag(detail: string, profilePath: string): ScrDiagnostic {
  return {
    code: "SC5001",
    message: `FFI manifest invalid: ${detail}`,
    loc: { file: profilePath, start: 0, end: 0 },
  };
}

/** SC5002 — a manifest binding must resolve to a signature-only ambient
 * function. A function with a body is ordinary scriptc code and must never
 * silently turn into a native call because its name happened to match. */
export function ffiBindingDiag(name: string, detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC5002",
    message: `FFI binding '${name}' cannot be resolved: ${detail}`,
    loc,
    hint:
      `declare it as a signature-only ambient function, for example ` +
      `'declare function ${name}(...): ...'; scriptc only replaces direct calls of that exact binding`,
  };
}

/** SC5003 — the ambient TypeScript signature and manifest ABI disagree. */
export function ffiSignatureDiag(name: string, detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC5003",
    message: `FFI binding '${name}' has an incompatible signature: ${detail}`,
    loc,
    hint:
      "FFI parameter classes: f64/u8/u32/i32 (TypeScript number), bool, string, and bytes " +
      "(Uint8Array/Buffer); return classes: f64/u8/u32/i32, bool, and void",
  };
}

/** SC5004 — the compiler driver could not build/link a valid outbound FFI
 * profile. This is source-facing because missing symbols, incompatible
 * archives, and unavailable system libraries are profile inputs rather than
 * compiler crashes. */
export function ffiNativeBuildDiag(detail: string, profilePath: string): ScrDiagnostic {
  return {
    code: "SC5004",
    message: `FFI native build failed: ${detail}`,
    loc: { file: profilePath, start: 0, end: 0 },
    hint:
      "check that every native symbol and system library exists, archive/object ordering is correct, " +
      "and each input matches the selected target",
  };
}

interface UnsupportedEntry {
  feature: string;
  milestone: Milestone;
  hint?: string;
}

export const UNSUPPORTED: Record<string, UnsupportedEntry> = {
  SC1010: {
    feature: "package imports",
    milestone: "M4",
    hint:
      "relative imports (./file, ../dir/file), package.json-mediated project " +
      "imports (#alias via the imports field, self-name references via " +
      "exports), installed npm packages (their code runs under --dynamic), " +
      "and the built-in fs, fs/promises, path, os, url, crypto, zlib, " +
      "child_process, net, http, tls, https, http2, dgram, dns, util, " +
      "util/types, string_decoder, querystring, readline, events, stream, " +
      "stream/promises, stream/consumers, buffer, assert, assert/strict, worker_threads, " +
      "cluster, tty, async_hooks, timers, timers/promises, " +
      "diagnostics_channel, perf_hooks, and module modules (bare or " +
      "node:-prefixed) and node:test and node:sqlite (node:-prefixed only, like in Node) " +
      "are supported",
  },
  // SC1011 (exports) shipped via export modifiers — retired, do not reuse.
  // Default exports/imports SHIPPED (expression, function/class declaration
  // — named and anonymous — `export { x as default }`, default re-exports,
  // and the CJS default interop). SC1012's remaining uses are the residual
  // edges, each named at its site: default imports of builtin modules
  // without a default surface, default-exporting a MUTABLE binding (Node
  // snapshots; not modeled), named imports from JSON modules, and the
  // require()-of-JSON forms.
  SC1012: {
    feature: "default exports/imports",
    milestone: "later",
    hint: "use named exports: export function f() {} / import { f } from \"./m\"",
  },
  // Namespace imports of USER modules shipped (`import * as ns from
  // "./m"` and `export * as ns from "./m"`: ns.member resolves statically
  // to the exporter's own registrations). SC1013's remaining uses name
  // their edges: the ns OBJECT as a first-class value, namespace imports
  // of JSON/CommonJS modules, runtime import = require(...) forms, and
  // require() in an ES module.
  SC1013: { feature: "namespace imports (* as ns)", milestone: "later" },
  SC1014: {
    feature: "re-exports and export lists",
    milestone: "later",
    hint: "export declarations directly: export function f() {}",
  },
  SC1015: { feature: "dynamic import()", milestone: "M4" },
  // Benign cycles are ADMITTED (Node runs them as cache hits), under two
  // rules that share this code but not their construct — read the MESSAGE,
  // which names which one refused and where:
  //  - ES-MODULE cycles: every cluster member's top level is
  //    declaration-only, and the closing edge's bindings are used only
  //    inside function bodies (mutual recursion, cross-module class
  //    references), plus closing edges that bind nothing readable.
  //  - COMMONJS cycles: the back edge's require binding is read only
  //    inside function bodies, and the required module does not REPLACE
  //    its export object (`module.exports = ...`) after handing the edge
  //    the old one — Node's partial-init hazard there is a stale object,
  //    not a temporal dead zone, and no read position rescues it.
  // SC1016 remains for exactly the cycles where Node's partial
  // initialization is observable.
  SC1016: {
    feature: "circular imports",
    milestone: "later",
    hint: "ES-module cycles with declaration-only top levels compile as-is, and so do CommonJS cycles whose cycle-crossing require bindings are read only inside function bodies; the fix depends on which the message names — move the named read or call into a function body, attach members to 'exports' instead of replacing 'module.exports', or break the named edge",
  },
  // Class DECLARATIONS shipped; SC1020's remaining use is class expressions.
  SC1020: { feature: "class expressions", milestone: "later" },
  // SC1021 (arrow functions/closures) and SC1022 (nested function
  // declarations) shipped — codes retired, do not reuse.
  // SC1023 (object literals) shipped as records — code retired, do not
  // reuse. (Spread, computed keys, getters/setters and `this` in
  // object-literal methods remain rejected via SC1090.)
  // SC1024 (arrays) shipped — code retired, do not reuse.
  // `var` declarations shipped (function-scope hoisting, redeclaration
  // merge, the shared-binding loop capture semantics). SC1030's remaining
  // uses are the var edges with no honest lowering — each names its shape
  // and remedy inline (a reference above the declaration whose early reads
  // would be an unrepresentable `undefined`; `var` loop bindings in
  // `for await`).
  SC1030: {
    feature: "var declarations",
    milestone: "later",
  },
  SC1031: { feature: "destructuring", milestone: "M2" },
  // SC1032 (multiple declarations in one statement) shipped — code retired,
  // do not reuse. (Multi-declaration for-loop initializers remain rejected
  // via SC1090.)
  // SC1033 (let without an initializer) shipped — code retired, do not
  // reuse.
  SC1040: {
    feature: "loose equality (== and !=)",
    milestone: "M4",
    hint: "use === / !== ('x == null' / 'x != null' — the null-or-undefined test — is supported; other loose comparisons need dynamic coercion semantics)",
  },
  // SC1041 (bitwise operators, ToInt32 semantics) shipped — code retired,
  // do not reuse.
  SC1042: {
    feature: "logical operators on mixed operand types",
    milestone: "later",
    hint: "give both operands the same type (number, string, or boolean)",
  },
  SC1043: { feature: "comparing non-number, non-string values", milestone: "M1" },
  SC1045: {
    feature: "increment/decrement in expression position",
    milestone: "later",
    hint: "use ++/-- as a standalone statement, or write x = x + 1",
  },
  SC1050: { feature: "labeled break/continue", milestone: "later" },
  // SC1051 (do-while loops) shipped — code retired, do not reuse.
  SC1052: { feature: "for-in loops", milestone: "M4" }, // for-of over arrays shipped in M1
  // SC1060 (switch statements) shipped — code retired, do not reuse.
  // SC1061 (exceptions: throw/try/catch/finally) shipped — code retired, do
  // not reuse. (Identifier catch bindings shipped too; what remains rejected
  // is destructuring patterns — SC1062 — un-narrowed binding uses —
  // SC1063 — and jumps crossing a finally — SC1090.)
  SC1062: {
    feature: "destructuring catch clause bindings",
    milestone: "later",
    hint: "bind an identifier (catch (e)) and narrow it — 'e instanceof Error' exposes .name/.message, typeof tests expose primitives",
  },
  SC1063: {
    feature: "this use of a catch binding",
    milestone: "later",
    hint: "a catch binding is typed by what was thrown — narrow before reading: 'if (e instanceof Error)' (then .name/.message), 'typeof e === \"string\"/\"number\"/\"boolean\"', or rethrow with 'throw e'; String(e) and `${e}` also compile ('Error: msg' for Error payloads — Node's String(), which has no stack), so 'e instanceof Error ? e.message : String(e)' works as-is",
  },
  SC1070: { feature: "async/await", milestone: "M3" },
  SC1071: { feature: "generators", milestone: "later" },
  // `this` in class methods (+ lexical capture by arrows) shipped; what
  // remains is `this` outside any method (top level, plain functions).
  SC1080: { feature: "'this' outside a class method", milestone: "later" },
  SC1090: { feature: "this syntax", milestone: "later" }, // generic fallback; message names the construct
  SC1100: {
    feature: "operations on 'unknown' values",
    milestone: "later",
    hint: "validate with 'as <type>' first — the cast checks the dynamic value at runtime and throws on mismatch",
  },
  SC1101: {
    feature: "converting typed values to 'unknown'",
    milestone: "later",
    hint: "numbers, strings, booleans, JSON-safe records/arrays/unions (a deep copy — the 'unknown' value does not alias the original, so a write through it is refused rather than lost), Uint8Array/Buffer (shared by reference — writes through the 'unknown' value DO reach the original), and functions over those (boxed, identity preserved) convert into 'unknown' slots; this value's type has no dynamic representation yet",
  },
  // Regex fences. SC1120 is the shared code for regex features outside the
  // supported slice (the rejection site names the construct). SC1121, the
  // statefulness fence, was retired when lastIndex became real state.
  SC1120: {
    feature: "this regex feature",
    milestone: "later",
    hint: "supported: literal regexes with the g/i/m/s/u/v/y flags — .test(), .exec()/.match()/.matchAll(), named capture groups (.groups, $<name> templates, \\k<name>), .source/.flags, and string replace/replaceAll/split with string replacement templates or a string-returning replacer function over capture groups the pattern always fills",
  },
};

/** The construct-fence codes MINTED BY FACTORY FUNCTIONS below (never keys
 * of UNSUPPORTED): the other half of the enumerable code registry, indexed
 * so the surface manifest (coverage/surface-manifest.ts) can catalog every
 * refusal code a program's constructs can meet. `status` says what the
 * refusal means for the construct: "dynamic-only" codes mark constructs
 * that RUN under --dynamic (the report's dynamic-capable family —
 * SC2010/SC2011/SC2012/SC2013); "unsupported" codes mark constructs with
 * no lowering on either tier. Process-level codes are deliberately absent:
 * preflight gates (SC0001–SC0004), comptime evaluation failures (SC1110),
 * the alternate-backend tier refusal (SC3001), and internal errors
 * (SC9001/SC9002/SC9003) report problems or engine tiers, not
 * language/stdlib surface.
 *
 * SC9003 is the only one of those that never appears at COMPILE time: it
 * is the emitted keyed-read-miss throw (`r[k]` on a result width with no
 * `undefined` in it — emit-walkers.ts's recordKeyGetHelper and
 * llvm/emitter.ts's @sc_bad_key), a catchable TypeError since 2026-10-19
 * (the same answer SC9004/strandedUnitTrap and SC9005/reqabsent already
 * give the identical "no sound value for this slot" question — formerly
 * an uncatchable abort, analogized at the time to the array-OOB
 * divergence), and it exists so that a failure which used to name no
 * code, no file and no line names all three. It has no registry entry
 * here for the same reason SC9001 has none: it reports a state the
 * program reached, not a surface the compiler declined. */
export const FENCE_CODES: Record<string, { name: string; status: "unsupported" | "dynamic-only" }> = {
  // SC2001 is the residual type fence: the named type-shape families each
  // carry their own code (SC2005 generic signatures, SC2006 index
  // signatures, SC2007 overloads, SC2008 intersections, SC2009 component
  // fences; standard-library types with no lowering report SC2020). What
  // remains here is the remainder the name enumerates.
  SC2001: { name: "values of types outside the compilable set (bigint and symbol primitives, constructor objects, and library-derived or unresolved generic shapes)", status: "unsupported" },
  SC2002: { name: "record shape flows outside the width-copy rules (shapes must match exactly or width-coerce)", status: "unsupported" },
  SC2003: { name: "union-to-union conversions outside the re-tagging rule", status: "unsupported" },
  SC2004: { name: "uses of a binding whose declaration did not compile (cascade marker)", status: "unsupported" },
  SC2005: { name: "values whose type keeps a generic call signature (a compiled function is one concrete signature)", status: "unsupported" },
  SC2006: { name: "index-signature object types outside the supported shape", status: "unsupported" },
  SC2007: { name: "values of overloaded function type (a compiled function value is one signature)", status: "unsupported" },
  SC2008: { name: "intersection types with no resolved lowering", status: "unsupported" },
  SC2009: { name: "supported container and function shapes over a component type outside its slot", status: "unsupported" },
  SC2010: { name: "constructs that exist only in the embedded dynamic engine", status: "dynamic-only" },
  SC2011: { name: "'any'-typed values and the operations on them", status: "dynamic-only" },
  SC2012: { name: "standard-library surface that runs in the embedded dynamic engine", status: "dynamic-only" },
  SC2013: { name: "npm package imports and values (the package's implementation runs in the embedded engine)", status: "dynamic-only" },
  SC2020: { name: "standard-library or @types/node surface with no lowering", status: "unsupported" },
  SC2030: { name: "npm package code that cannot be embedded for the dynamic engine", status: "unsupported" },
};

export function unsupportedDiag(
  code: keyof typeof UNSUPPORTED & `SC${number}`,
  loc: SrcLoc,
  featureOverride?: string,
  hintOverride?: string,
): ScrDiagnostic {
  const entry = UNSUPPORTED[code]!;
  const feature = featureOverride ?? entry.feature;
  const diag: ScrDiagnostic = {
    code,
    message: `${feature} ${plural(feature) ? "are" : "is"} not supported yet`,
    loc,
    milestone: entry.milestone,
  };
  const hint = hintOverride ?? entry.hint;
  if (hint !== undefined) diag.hint = hint;
  return diag;
}

function plural(feature: string): boolean {
  const head = feature.split(" (")[0]!.trim();
  return /s$/.test(head) && !/(?:ness|this|ss)$/.test(head);
}

export function tscPassthroughDiag(message: string, loc: SrcLoc): ScrDiagnostic {
  return { code: "SC0001", message, loc };
}

/** The project's tsconfig disables strictNullChecks, which scriptc cannot
 * adopt: null and undefined are DISTINCT STATIC TYPES in the value model
 * (union arms with their own runtime representation) — with the knob off,
 * every type silently includes them and nothing about the model holds. The
 * config gate fails loudly instead of silently re-enabling the knob. */
/** True for the sync channel's surfaced Go panics: typescript-go wraps a
 * server-side panic into a thrown Error whose message starts "panic:" and
 * keeps the server intact (the prefetch fence's original finding). The
 * 2026-07-19 sweep's three upstream panics — the TupleType interface
 * conversion, the import.defer Debug failure, the 1e999 JSON marshal — all
 * arrive in this shape. */
export function isCheckerPanic(e: unknown): e is Error {
  return e instanceof Error && e.message.startsWith("panic:");
}

/** A Go panic inside the typescript-go checker reached through a query
 * about this source position. Upstream bugs from scriptc's point of view —
 * but scriptc still owes a source-anchored diagnostic, never a crashed
 * CLI. */
export function checkerPanicDiag(detail: string, loc: SrcLoc): ScrDiagnostic {
  // Go's encoding/json/v2 Hyrum-proofs its error strings: each process
  // coin-flips between "cannot" and "unable to" as the modal verb
  // (errorModalVerb over randomized map iteration), so the same panic
  // renders two ways across tsgo spawns. scriptc's output is deterministic;
  // pin one spelling before relaying.
  const stable = detail.replace(/\bunable to (marshal|unmarshal|handle)\b/g, "cannot $1");
  return {
    code: "SC0004",
    message: `the TypeScript checker crashed answering a query here (an upstream typescript-go bug): ${stable}`,
    loc,
  };
}

/** An imported .json module whose text strict JSON.parse rejects (a leading
 * `//` comment line — the importAttributes11 shape). tsgo tolerates it, so
 * the SC0001 passthrough never fires; Node itself refuses to import such a
 * module at runtime, and the honest answer is a source-anchored gate at the
 * import, never an uncaught parse throw. */
export function invalidJsonModuleDiag(fileName: string, detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC0003",
    message: `imported JSON module '${fileName}' is not valid JSON (${detail})`,
    loc,
  };
}

export function strictNullChecksFloorDiag(configFile: string): ScrDiagnostic {
  return {
    code: "SC0002",
    message:
      "this project's tsconfig disables strictNullChecks, which scriptc requires " +
      "(null and undefined are modeled as distinct static types; without the knob " +
      "every type silently includes them)",
    loc: { file: configFile, start: 0, end: 0 },
    hint: 'set "strictNullChecks": true (or "strict": true) in the project tsconfig',
  };
}

export function unsupportedTypeDiag(typeText: string, loc: SrcLoc): ScrDiagnostic {
  // `any` gets its own wording AND its own code: it is not an unsupported
  // value type but a construct with a DYNAMIC lowering — under --dynamic,
  // any-typed code runs in the embedded engine. This build didn't opt in,
  // so each site reports the choice: pay ~620KB, or stay static with
  // 'unknown' + a checked cast. The distinct code lets the coverage report
  // separate "runs with --dynamic" from "cannot compile". One voice with
  // SC2010/SC2012: same message shape, same cost figure, same
  // stay-static alternative shape.
  if (typeText === "any") {
    return {
      code: "SC2011",
      message: `values of type 'any' run in the embedded dynamic engine, which this build does not include`,
      loc,
      milestone: "M4",
      hint: "build with --dynamic to run 'any'-typed code in the embedded engine (adds ~620KB to the binary), or stay static with 'unknown' and a checked cast ('x as T')",
    };
  }
  // The RESIDUAL type fence: the named families (generic signatures —
  // SC2005, index signatures — SC2006, overloads — SC2007, intersections —
  // SC2008, component fences — SC2009, standard-library types — SC2020)
  // all speak before badType reaches for this, so what lands here is the
  // remainder the registry entry enumerates: bigint/symbol primitives,
  // constructor objects, and library-derived or unresolved generic shapes.
  return {
    code: "SC2001",
    message:
      `values of type '${typeText}' cannot be compiled yet ` +
      `(supported: number, string, boolean, arrays, Maps, Sets, RegExp, functions, classes, records, unions of those, and 'unknown')`,
    loc,
    milestone: "M2",
  };
}

/** A type with a DYNAMIC representation but no static one — `any[]`,
 * records/functions with `any`-typed members, or a shipped-.d.ts type whose
 * values are island handles. The caller PROVED the claim by re-running
 * mapType with `dynamic: true` before choosing this wording, so the message
 * is a measured fact, not a guess. SC2011 like the bare-`any` arm of
 * unsupportedTypeDiag (one dynamic-family code per story: this is the
 * "values of this TYPE run in the engine" story), and "runs in" voice like
 * SC2012 — the value exists under --dynamic; the build just didn't opt in. */
export function requiresDynamicTypeDiag(typeText: string, loc: SrcLoc, because?: string | null): ScrDiagnostic {
  return {
    code: "SC2011",
    message: `values of type '${typeText}' have no static representation but run in the embedded dynamic engine, which this build does not include${because ? ` (the static mapping refuses: ${because})` : ""}`,
    loc,
    milestone: "M4",
    hint: "build with --dynamic to run these values in the embedded engine (adds ~620KB to the binary), or restate the type inside the static surface (https://scriptc.dev/limitations describes the boundary)",
  };
}

/** A value whose type keeps a GENERIC call signature (`let g: <T>(x: T) =>
 * T`, a stored generic function, a call result the checker left
 * higher-order generic): every compiled function is one concrete
 * signature, so a slot that keeps type parameters has no instance to hold
 * — the generic-value monomorphization rule, named instead of the generic
 * supported-types recitation. */
export function genericSignatureTypeDiag(typeText: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2005",
    message: `values of type '${typeText}' cannot be compiled: the signature keeps its type parameters, and a compiled function is always one concrete signature (generic functions monomorphize per pinned signature — declarations, methods, and never-reassigned bindings holding a generic arrow/function expression, an alias of a registered generic function, or a function initializer under a generic-signature annotation)`,
    loc,
    milestone: "M2",
    hint: "annotate the destination with a concrete signature (e.g. '(x: number) => number'), instantiate explicitly ('f<number>'), or call the generic function directly",
  };
}

/** An index-signature object type that STILL does not map: STRING and
 * NUMBER index signatures compile (declared fields + an overflow map for
 * undeclared keys, number keys canonicalized to their JS string spelling)
 * over the whole overflow-store value domain — data values, functions
 * (the command-registry pattern), Maps/Sets, nested index-signature
 * records, and the checked-dynamic value ('unknown' and 'any' — one
 * store, differing only in what tsc lets a READ of it flow into) — so
 * reaching this means a symbol-keyed signature, dual signatures with
 * UNEQUAL value types, or a value type
 * with no representation at all (Dates, typed arrays beyond the domain,
 * lib API objects). The message points at the working alternatives. */
export function indexSignatureTypeDiag(typeText: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2006",
    message: `values of type '${typeText}' cannot be compiled: this index signature is outside the supported shape (string or number keys; values limited to numbers, strings, booleans, records, classes, arrays, unions, functions, Maps, Sets, RegExps, Promises, 'unknown', or 'any')`,
    loc,
    milestone: "M2",
    hint: "string- and number-keyed index signatures over the supported value types compile directly (an 'any'- or 'unknown'-valued one rides the checked-dynamic store); symbol keys and dual signatures with unequal value types have no lowering",
  };
}

/** A value whose type declares TWO OR MORE call signatures (an overloaded
 * function type: `{ (x: "a"): string; (x: "b"): number }`, the on()-style
 * listener registries, overloaded stdlib functions stored as values): a
 * compiled function value is exactly one signature, so a multi-signature
 * slot has no instance to hold. CALLS of overloaded declarations resolve
 * per call site and compile — it is the VALUE position that fences. */
export function overloadedSignatureTypeDiag(typeText: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2007",
    message: `values of type '${typeText}' cannot be compiled: the type declares multiple call signatures (overloads), and a compiled function value is always one concrete signature`,
    loc,
    milestone: "M2",
    hint: "annotate the slot with the ONE signature the program actually calls (e.g. '(x: number) => string'), or wrap the overloaded function in a single-signature arrow",
  };
}

/** An intersection type that resolved to no lowering. The intersections
 * that DO compile never reach this: object-member intersections resolve
 * through the record path (`A & B` interns the combined shape),
 * function-with-properties hybrids map to `%call` records, and
 * mixin-instantiation intersections resolve by chain structure to their
 * pinned instantiation. What lands here is the remainder — an intersection
 * part outside those rules, or a mixin intersection no chain pins. */
export function intersectionTypeDiag(typeText: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2008",
    message: `values of type '${typeText}' cannot be compiled: this intersection resolves to no runtime shape`,
    loc,
    milestone: "M2",
    hint: "restate the intersection as a single interface or type literal with the combined members; mixin-produced intersections compile where the mixin chain pins one instantiation",
  };
}

/** A SUPPORTED shape over a component type outside its slot: the Map/Set
 * key-value domains, array and tuple elements, union arms, function
 * parameters/returns, and record members. The container is not the blocker
 * — `detail` (computed by describeComponentBlocker/
 * describeRecordMemberBlocker in frontend/types.ts, which mirror mapType's
 * own rules) names the component and the slot it cannot fill. */
export function componentTypeDiag(typeText: string, detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2009",
    message: `values of type '${typeText}' cannot be compiled: ${detail}`,
    loc,
    milestone: "M2",
    hint: "the outer shape is supported — the named component is the blocker; restate it inside the compilable set (number, string, boolean, arrays, Maps, Sets, RegExp, functions, classes, records, unions of those, and 'unknown')",
  };
}

/** A REACHED use of standard-library surface with no lowering — the scope
 * fence of the real-lib type world. The checker sees the full es2025
 * standard library, so `Symbol`, `new Date()`, `p.then(...)`, `Math.min`
 * with three arguments all TYPECHECK; each use site of surface (or a call
 * form of it) that nothing lowers reports here instead of the old minimal-
 * ambient "Cannot find name" — and never ICEs. `surface` names what was
 * used ('Symbol', 'Math.sumPrecise', 'new Date', 'string.normalize'). */
export function noLoweringDiag(
  surface: string,
  loc: SrcLoc,
  hint?: string,
  viaNodeTypes = false,
): ScrDiagnostic {
  // Same code, two provenances: with the project's @types/node adopted,
  // the checker also sees everything IT declares (Buffer, process.stdout,
  // fetch, the undici web globals, ...) — a reached use of node-typed
  // surface nothing lowers is the same fence, blamed at @types/node so the
  // report reads honestly ("typed by @types/node" — not "standard
  // library").
  return {
    code: "SC2020",
    message: viaNodeTypes
      ? `'${surface}' is typed by @types/node but has no scriptc lowering yet`
      : `'${surface}' is part of the standard library types but has no scriptc lowering yet`,
    loc,
    milestone: "later",
    hint:
      hint ??
      (viaNodeTypes
        ? "the type checker sees everything @types/node declares, but only the supported surface compiles (https://scriptc.dev/limitations)"
        : "the type checker sees the full standard library, but only the supported surface compiles (https://scriptc.dev/limitations)"),
  };
}

/** Records are monomorphic structs, so a value's shape must match the
 * expected shape exactly OR narrow through the width-copy family
 * (recordWidthPlan / the overflow capture: target fields copied off the
 * source, extra fields dropped, per-field lifts). What reaches this is
 * the RESIDUE those rules decline — `detail`, when the classifier has a
 * pointed answer (describeRecordWidthBlocker), names the first blocking
 * rule instead of leaving two near-identical type prints to eyeball. */
export function recordShapeMismatchDiag(
  expectedText: string,
  actualText: string,
  loc: SrcLoc,
  detail?: string,
): ScrDiagnostic {
  return {
    code: "SC2002",
    message:
      `record shapes must match exactly or width-coerce: expected '${expectedText}', got '${actualText}'` +
      (detail !== undefined ? ` — ${detail}` : ""),
    loc,
    milestone: "later",
    hint: "width subtyping compiles as a copy (each expected field copied off the source; extra fields drop) — this pair is outside the copy's rules; build a literal with exactly the expected fields instead",
  };
}

/** Union values carry a runtime tag assigned per-union: a value of one
 * union type flowing into a DIFFERENT union's slot re-tags at runtime when
 * every source arm has a home in the destination (`A | B` into `A | B | C`
 * — see unionRetagHelper). What this rejects is the remainder: a source arm
 * with no identical destination arm, where the value could not be
 * represented in the target union at all. */
export function unionMismatchDiag(
  expectedText: string,
  actualText: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC2003",
    message:
      `union types must match exactly: expected '${expectedText}', got '${actualText}' ` +
      `(a union re-tags into another union only when every arm of the source has an identical arm in the destination, or is a record/array that width-coerces into exactly one destination arm)`,
    loc,
    milestone: "later",
    hint: "narrow the value to a SINGLE arm first (a discriminant check, or '!== undefined'/'!== null' for unit arms); a plain arm value widens into any union that contains it, and a whole union widens into any union whose arms include the source's",
  };
}

/** A use of a binding whose DECLARATION did not compile: the declaration
 * site already carries the real diagnostic (a fenced type, a blocked
 * signature, an unsupported binding form), and every later reference falls
 * through the resolution steps because no local/global/function was ever
 * registered under the symbol. This cascade marker names the binding and
 * points back at the root cause instead of misreporting the reference as
 * an unsupported construct of its own. */
export function blockedBindingUseDiag(name: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2004",
    message: `uses of '${name}' inherit the blocker on its declaration`,
    loc,
    milestone: "later",
    hint: `the declaration of '${name}' did not compile — fix the diagnostic reported there and these sites clear with it`,
  };
}

/** An OPERATION on an `any`-typed value with no static lowering, in a
 * static build. The honest static subset of `any` compiles (bindings ride
 * the checked-dynamic tree — declarations, assignments, reads, equality,
 * typeof, truthiness, templates, calls through boxed functions), but the
 * operations that need JS's full coercion/mutation semantics (operators,
 * expando writes, computed member names, iteration) execute only in the
 * engine. Same code as the `any` type fence (SC2011) so the coverage
 * report and the two-tier retry treat both as one dynamic-capable family:
 * the island lifts exactly these sites. */
export function anyOpRequiresDynamicDiag(feature: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2011",
    message: `${feature} on 'any'-typed values runs in the embedded dynamic engine, which this build does not include`,
    loc,
    milestone: "M4",
    hint: "build with --dynamic to run 'any'-typed code in the embedded engine (adds ~620KB to the binary), or stay static with 'unknown' and a checked cast ('x as T')",
  };
}

/** A construct that needs the embedded dynamic-island engine was used in a
 * static build. Static is the default and never silently embeds the engine
 * (~620KB); the fix is spelled out in the hint, not applied implicitly.
 * "Requires" (vs SC2011/SC2012's "runs in"): the construct is engine-only
 * — it has no static form to stay with, so the hint offers no alternative. */
export function requiresDynamicDiag(feature: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2010",
    message: `${feature} requires the embedded dynamic engine, which this build does not include`,
    loc,
    milestone: "M4",
    hint: "build with --dynamic to embed the engine (adds ~620KB to the binary); static builds never include it",
  };
}

/** An ambient API with an island-backed lowering (Math.*, number/string
 * methods beyond the static set, parseFloat, ...) was used in a static
 * build. Same contract as SC2010, its own code so the coverage report can
 * name the construct: the call RUNS under --dynamic (the engine executes
 * it with JS-exact semantics); without the flag each use site reports the
 * choice instead of ICEing or failing at link time. */
export function requiresDynamicApiDiag(feature: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2012",
    message: `${feature} runs in the embedded dynamic engine, which this build does not include`,
    loc,
    milestone: "M4",
    hint: "build with --dynamic to run this call in the embedded engine (adds ~620KB to the binary); static builds never include it",
  };
}

/** Packages whose provenance SOURCE COULD NOT BE FETCHED on this run --
 * a transport failure, not a decision. Pushed in by the provenance
 * registry rather than imported from it, so diagnostics keep depending on
 * nothing.
 *
 * Why the island diagnostics need to know. `--provenance-sources` degrades
 * to the island when a fetch throws, and the build then fails with errors
 * that name the USER'S OWN source and advise `--dynamic` -- while the real
 * cause is a `note:` line at the top saying `fetch failed`. Measured: the
 * same driver, same flags, same source, built green on one run and red with
 * 7 errors on another, and the only difference was whether the network
 * answered. A reader of those 7 errors has no way to know the provenance
 * lane never ran. */
let provenanceUnfetched: ReadonlySet<string> = new Set<string>();

export function setProvenanceUnfetched(names: Iterable<string>): void {
  provenanceUnfetched = new Set(names);
}

/** The package name a specifier belongs to (`zapo-js/util` -> `zapo-js`,
 * `@scope/p/sub` -> `@scope/p`). */
function packageNameOfSpecifier(spec: string): string {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? spec);
}

/** The hint for an island diagnostic: normally "build with --dynamic", but
 * when this package's provenance source could not be fetched, the honest
 * one -- because `--dynamic` is not the fix for a network failure, and
 * re-running is. */
function islandHint(pkg: string): string | undefined {
  if (provenanceUnfetched.has(packageNameOfSpecifier(pkg))) {
    return (
      `this build did NOT use the provenance lane for '${packageNameOfSpecifier(pkg)}': resolving its attested ` +
      "source threw on this run (the provenance note for it, above, says what), so the package fell back to the " +
      "island and these sites are the FALLBACK's refusals, not the lane's answer -- re-run before changing any " +
      "source; --dynamic would embed the engine rather than fix the resolution"
    );
  }
  return undefined;
}

/** Plain mode compiles no package from its source, and nothing in a refusal says which flag does. The first refusal about each installed
 * package (its site inside the package, or an SC2013 naming it) says so, as a possibility: whether a verified source exists is only known
 * after fetching it. Under --provenance-sources the lane already ran, and its own note says why a package is missing from it. */
export function suggestProvenanceSources(diags: ScrDiagnostic[], provenanceActive: boolean): ScrDiagnostic[] {
  if (provenanceActive) return diags;
  const packageOf = (d: ScrDiagnostic): string | undefined => {
    const inside = /\/node_modules\/((?:@[^/]+\/)?[^/@.][^/]*)\//.exec(d.loc.file.replace(/\\/g, "/").replace(/^.*(?=\/node_modules\/)/, ""));
    return d.npmPackage ?? inside?.[1];
  };
  // the first in reading order: the report sorts by place, so that is where the reader meets the package
  const first = new Map<string, ScrDiagnostic>();
  for (const d of diags) {
    const pkg = packageOf(d);
    const at = pkg === undefined ? undefined : first.get(pkg);
    if (pkg !== undefined && (at === undefined || d.loc.file < at.loc.file || (d.loc.file === at.loc.file && d.loc.start < at.loc.start))) first.set(pkg, d);
  }
  return diags.map((d) => {
    const pkg = packageOf(d);
    if (pkg === undefined || first.get(pkg) !== d) return d;
    const tip =
      `--provenance-sources may compile '${pkg}' from its verified source (an npm attestation, or else the tarball matching your ` +
      "lockfile's integrity digest)";
    return { ...d, hint: d.hint === undefined ? tip : `${d.hint}; ${tip}` };
  });
}

const hintField = (hint: string | undefined): { hint?: string } => (hint === undefined ? {} : { hint });

/** An npm package import in a static build. The package's shipped JS has
 * exactly one execution home — the embedded engine — so the import itself
 * "requires" (SC2010's voice); its own code so the coverage report can
 * attribute sites per package. */
export function requiresDynamicImportDiag(pkg: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2013",
    message: `importing '${pkg}' requires the embedded dynamic engine, which this build does not include — the package's implementation runs there`,
    loc,
    milestone: "M4",
    npmPackage: packageNameOfSpecifier(pkg),
    ...hintField(islandHint(pkg)),
  };
}

/** A USE SITE of a value whose type the package's .d.ts declares, in a
 * static build. Message names ONLY the package (never the type) so the
 * coverage report groups all of a package's sites into one line. */
export function requiresDynamicPackageDiag(pkg: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2013",
    message: `values from the '${pkg}' package run in the embedded dynamic engine, which this build does not include`,
    loc,
    milestone: "M4",
    npmPackage: packageNameOfSpecifier(pkg),
    ...hintField(islandHint(pkg)),
  };
}

/** Building the embedded npm runtime graph failed — the package's entry
 * or one of its internal modules can't resolve, or it needs a Node builtin
 * the island doesn't shim. Named per problem, at the import site. */
export function npmEmbedFailedDiag(detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2030",
    message: `cannot embed npm package code: ${detail}`,
    loc,
    milestone: "later",
    hint: "the package's runtime JS is embedded at build time and executed in the island; packages that reach outside the shimmed builtins (events, path, fs, os, process, util, buffer, stream, crypto, zlib, url, assert, and the rest of `scriptc coverage`'s shimmed table — http/https clients and net/tls load too; http2 and worker_threads are the notable absences) do not run yet",
  };
}

/** comptime went wrong at evaluation time. The callback runs in an isolated
 * `node:vm` context inside the compiler's own Node process and its RESULT is
 * baked into the binary as a literal — everything that can fail at that
 * stage lands here with a specific detail: the callback threw, evaluation
 * exceeded the compile-time budget, or the returned value cannot be written
 * as a literal of the expected type (NaN/Infinity, undefined/null/functions,
 * shape mismatches — the detail names the offending path, dynCheck-style). */
export function comptimeFailedDiag(detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC1110",
    message: `comptime evaluation failed: ${detail}`,
    loc,
  };
}

/* ── SC4xxx: library-mode/profile refusals ─────────────────────────────────
 * The library-emission mode's own code block (design §5.4 + the ratified
 * SC4xxx range): neither preflight nor type rules nor backend coverage —
 * each refusal names the profile entry involved and the fix. Profile
 * teaching text no longer threads through individual factories: EVERY
 * library-mode refusal passes through one decoration pass
 * (library/fence-eval.ts's decorateLibraryRefusals — the SC4004/SC4005
 * rider generalized to any refusal code or manifest id), which attaches
 * the profile's text as the diagnostic's attributed `note`. */

/** SC4001 — the profile file itself is malformed: parse errors, unknown
 * fields at meaning-changing positions, prefix violations, duplicate
 * symbols, bad C identifiers. Anchored at the profile file. */
export function libProfileDiag(detail: string, profilePath: string): ScrDiagnostic {
  return {
    code: "SC4001",
    message: `library profile invalid: ${detail}`,
    loc: { file: profilePath, start: 0, end: 0 },
  };
}

/** SC4002 — an export-map entry names something the entry module does not
 * export as a function value. */
export function libExportUnresolvedDiag(exportName: string, detail: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC4002",
    message: `library export '${exportName}' cannot be resolved: ${detail}`,
    loc,
    hint:
      "the export map may only name function declarations exported by the profile's ONE entry module; " +
      "a program with exports scattered across files writes a one-line facade module that re-exports them " +
      "and points the profile's entry at the facade",
  };
}

/** SC4003 — a mapped export's parameter or return is outside the v1
 * marshalling classes, or does not fit the class the profile declared. */
export function libUnmappableSignatureDiag(
  exportName: string,
  position: string,
  detail: string,
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC4003",
    message: `library export '${exportName}': ${position} ${detail}`,
    loc,
    hint:
      "marshalling classes: f64/u8/u32/i32 (TS number; the integer plumbing classes are param-only), i64/u64 (TS number, " +
      "prove-or-refuse at compile time — params and returns), bool, string, bytes (Uint8Array/Buffer), and a void return; " +
      "records and unions slot in when the contract-sidecar conversation (asks 2/3) lands — deferral, not permanent unsupport",
  };
}

/** SC4004 — a mapped export is async or a generator: a synchronous ABI
 * entry cannot be either. The profile's teaching arrives via the shared
 * decoration pass (the "async" shared key or an SC4004 key). */
export function libAsyncExportDiag(
  exportName: string,
  kind: "async" | "generator",
  loc: SrcLoc,
): ScrDiagnostic {
  return {
    code: "SC4004",
    message: `library export '${exportName}' is ${kind === "async" ? "an async function" : "a generator"} — a profile entry is a synchronous ABI symbol`,
    loc,
    hint: "expose a synchronous facade function and map that instead",
  };
}

/** SC4005 — the library module graph reaches event-loop or ambient-process
 * surface (async functions, generators, timers, sockets, signals, child
 * processes, ...): async_free is a v1 REQUIREMENT, derived from the module
 * graph, never observed at runtime. */
export function libAsyncSurfaceDiag(surface: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC4005",
    message: `library mode requires an async_free module graph, and this graph reaches ${surface}`,
    loc,
    hint:
      "v1 library artifacts link no event loop, install no signal handlers, and create no threads — remove the surface from " +
      "everything the entry module reaches",
  };
}

/** SC4008 — the ask-5 determinism denial: the profile fences a surface by
 * its surface-manifest id, and the compiled library module graph REACHES
 * it. Minted only for manifest entries the static tier compiles (a fenced
 * surface the tier refuses anyway keeps its own code, with the fence's
 * teaching riding that refusal as the note); anchored at the reaching
 * construct. `surfaceCode` is the diagnostic code the manifest entry
 * carries, when it carries one. */
export function libFenceDiag(
  profileName: string,
  surfaceId: string,
  surfaceName: string,
  loc: SrcLoc,
  surfaceCode?: string,
  teaching?: string,
): ScrDiagnostic {
  const diag: ScrDiagnostic = {
    code: "SC4008",
    message: `the '${profileName}' profile fences '${surfaceId}' (${surfaceName}${surfaceCode !== undefined ? `, ${surfaceCode}` : ""}), and this library graph reaches it`,
    loc,
    hint:
      "the profile denies this surface at compile time (a determinism fence over the surface manifest's ids) — " +
      "remove the use from everything the entry module reaches, or lift the fence",
  };
  if (teaching !== undefined) diag.note = `from the '${profileName}' profile: ${teaching}`;
  return diag;
}

/** SC4006 — island/dynamic machinery on the library path: --dynamic,
 * --npm-static as a FLAG, `any`-typed island surface. Bare npm imports
 * themselves are not this code: an eligible package compiles statically
 * as part of the library graph, an ineligible one refuses SC4013. */
export function libDynamicDiag(what: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC4006",
    message: `${what} is not available in library mode — the island engine and embedded npm graphs are executable-lane machinery`,
    loc,
    hint: "library artifacts are provable only for the static tier: no engine, no hidden init, no threads",
  };
}

/** SC4007 — a mapped export whose signature keeps type parameters: every
 * compiled function is one concrete signature (the SC2005 monomorphization
 * rule, re-anchored at the profile entry). */
export function libGenericExportDiag(exportName: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC4007",
    message: `library export '${exportName}' is generic — a profile entry needs one concrete compiled signature`,
    loc,
    hint:
      "pin a concrete instantiation in the entry (or facade) module and map that: " +
      "export const update_f64 = update<number>",
  };
}

/** SC4009 — the contract sidecar cannot be projected: a profile
 * designation names nothing the entry declares, a designated type falls
 * outside the schema's closed vocabulary, or a contract convention const
 * is malformed. The sidecar records verdicts, never guesses — anything
 * unprojectable refuses with the offending declaration named. */
export function libSidecarDiag(detail: string, loc: SrcLoc, hint?: string): ScrDiagnostic {
  return {
    code: "SC4009",
    message: `contract sidecar: ${detail}`,
    loc,
    hint:
      hint ??
      "the sidecar's type table speaks a closed vocabulary (bool, number, string/Uint8Array, optional, arrays, " +
      "named records, string-literal-union enums, and kind-tagged unions of object literals) read from the entry " +
      "module's exported declarations in source order",
  };
}

/** SC4010 — a tabled or designated type's members gather from MORE THAN
 * ONE declaration site (interface merging, module augmentation, a
 * same-name exported declaration in another module): the merged member
 * order is a checker implementation detail no sidecar consumer can
 * reproduce from source, and declaration order IS the wire contract. The
 * teaching names every contributing site. */
export function libSidecarMergedDiag(name: string, sites: readonly string[], loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC4010",
    message: `contract sidecar: '${name}' gathers members from ${sites.length} declaration sites (${sites.join(", ")}) — a tabled type's order must derive from ONE declaration site`,
    loc,
    hint:
      `merged declaration order is a checker implementation detail that no sidecar consumer can reproduce from source — ` +
      `collapse '${name}' into a single declaration and delete or rename the other site(s): ${sites.join(", ")}`,
  };
}

/** SC4011 — a conditional or mapped type produces a tabled or designated
 * type: type-level computation has no author-visible declaration order,
 * so its member order cannot be the wire contract. */
export function libSidecarComputedDiag(name: string, which: "conditional" | "mapped", loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC4011",
    message: `contract sidecar: '${name}' is produced by a ${which} type — a tabled or designated type needs literal, declaration-ordered members`,
    loc,
    hint:
      "table and arm order is wire contract read from the declaration site, and a computed type's member order is " +
      "checker evaluation, not source — spell the union's arms (or the record's fields) literally in one declaration",
  };
}
/** SC4012 — the library-mode host-contract violation trap a generated
 * entry wrapper raises when an inbound value falls outside its marshalling
 * class's f64-exact range: a bytes buffer's declared length past 2^53−1
 * (no real buffer), or an i64/u64 parameter past ±(2^53−1) (ask 4 — the
 * value cannot ride f64 exactly, and silent rounding is a coercion the
 * author never wrote). In both shapes the host and the library disagree
 * about the call contract. A RUNTIME code, never a compile-time refusal:
 * it rides the structured trap-teaching message (library/trap-teaching.ts)
 * the wrapper delivers through the panic sink, alongside the trapping
 * export's C symbol and the profile's teaching and remediation text for
 * this code when the profile supplies them. */
export const LIB_INBOUND_BYTES_TRAP_CODE = "SC4012";

/** SC4013–SC4019 — the library-mode runtime detected-trap family. RUNTIME
 * codes like SC4012, never compile-time refusals: every trap the runtime
 * DETECTS in library mode reaches the panic sink as a structured
 * trap-teaching message (library/trap-teaching.ts's encoding), assembled by
 * the library trap funnel (scr_library.c) with the baseline human line
 * unchanged as field 0, one of these codes, and the trapping entry's
 * symbol; a profile may overlay teaching/remediation text per code through
 * the program TU's overlay table. The kinds are the runtime's ACTUAL trap
 * sites, classified by the funnel over the sites' message conventions:
 *
 *   SC4013  escaped exception at an entry (the "Uncaught ..." renderer,
 *           scr_library_check_exc — declared entries do not throw)
 *   SC4014  range trap ("scriptc: RangeError: ...": array/typed-array
 *           index out of bounds, pop() on empty, invalid count value)
 *   SC4015  type trap ("scriptc: TypeError: ...": a keyed read miss on a
 *           result type that cannot say undefined)
 *   SC4016  syntax trap ("scriptc: SyntaxError: ...": invalid regular
 *           expression at runtime construction)
 *   SC4017  out of memory ("scriptc: out of memory")
 *   SC4018  internal invariant failure ("scriptc: internal error: ...")
 *   SC4019  other detected trap (the family's residual: environment
 *           failures like getcwd/os lookups, unsupported regex
 *           operations, circular-structure conversion, the RC audit)
 *
 * There is no arithmetic/div-by-zero kind: JS division never traps, so the
 * runtime has no such site. The list here is the compile-time face of the
 * family (profile overlay filtering); the funnel's classification table in
 * scr_library.c is the runtime face — keep the two in step. */
export const LIB_RUNTIME_TRAP_CODES = [
  "SC4013",
  "SC4014",
  "SC4015",
  "SC4016",
  "SC4017",
  "SC4018",
  "SC4019",
] as const;
/** SC4020 — a bare npm specifier in a library graph naming a package that
 * fails the npm-static eligibility bar (own .d.ts, unminified shipped JS,
 * no build-transform markers) or whose static compilation the preflight
 * had to refuse. Library mode is STATIC-OR-REFUSE by construction: the
 * island/dynamic tier the executable lane falls back to does not exist on
 * this path (SC4006's ground), so the refusal names the package, the
 * specific bar it missed, and the remedy. */
export function libNpmIneligibleDiag(pkg: string, reason: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC4020",
    message: `library mode compiles npm packages statically or not at all, and '${pkg}' cannot compile statically: ${reason}`,
    loc,
    hint:
      "library artifacts have no island/dynamic tier to fall back to — vendor the code you need from the package as project modules, or drop the dependency",
  };
}

/** SC4021/SC4022/SC4023 — the ask-4 integer-boundary refusals, one code
 * per failed obligation (the §2.4 check order picks exactly one). Every
 * refusal carries the teaching triple: the SLOT (its sidecar slot path +
 * the declared class), the FAILED OBLIGATION with the observed evidence
 * (`detail` — the proven range, the may-be-NaN finding, or the spelling
 * and its f64 read-back), and the AUTHOR'S FIX (`fix` — the concrete
 * edit that states intent), anchored at the offending expression.
 * Profile teachings ride any of the three codes as the attributed note
 * via the shared decoration pass. */
export function libIntBoundaryDiag(
  path: string,
  cls: "i64" | "u64",
  obligation: "representability" | "wholeness" | "range",
  detail: string,
  fix: string,
  loc: SrcLoc,
): ScrDiagnostic {
  const code = obligation === "representability" ? "SC4021" : obligation === "wholeness" ? "SC4022" : "SC4023";
  return {
    code,
    message: `integer slot '${path}' (${cls}) cannot be proven — ${obligation} failed: ${detail}`,
    loc,
    hint: fix,
  };
}

export function iceDiag(message: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC9001",
    message: `internal compiler error: ${message} — please report this`,
    loc,
  };
}

/** A record shape a FAILED mapping left reachable (see ShapeRegistry.poisonPendingShape):
 * the program does not compile, named by the type whose mapping failed. */
export function poisonedRecordShapeDiag(typeText: string, loc: SrcLoc): ScrDiagnostic {
  return {
    code: "SC2009",
    message:
      `values of type '${typeText}' cannot be compiled: a reference to it survived a failed mapping`,
    loc,
    milestone: "M2",
  };
}
