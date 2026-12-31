# Changelog

All notable changes to scriptc will be documented in this file.

## Unreleased

<!-- release:start -->

## 0.3.0

About 1,380 commits since 0.2.0. The three packages move together: `@scriptc-fork/compiler` pins `@scriptc-fork/runtime` exactly and `@scriptc-fork/scriptc` pins the compiler exactly.

### Features

- **`node:sqlite` compiles natively** over a vendored SQLite.
- **HTTP agents.** A program can pass its own agent, extend `http.Agent` or `https.Agent`, hand a request a socket of its own (the shape proxy agents use), and keep sockets alive for reuse. Request options may be built at run time.
- **More of the web and Node APIs:** `fetch` redirect modes `manual` and `error`, `AbortSignal.timeout` and `AbortSignal.any`, `Blob` and `File`, `net.BlockList`, `events.once` over emitters and sockets, raw `zlib` streams and stream options, ML-KEM keys, `http.STATUS_CODES`, `localeCompare` with a locale and options, `toPrecision` and `toExponential`.
- **More of the language:** `for-in` over `any` values and class instances, `new.target`, `Function.name`, async generator function expressions, `for await` over values known only at run time, enum objects (also as `tsc` emits them for CommonJS), and `Set<any>`.
- **A native worker pool.** `crypto.randomFill`, the promise forms of `randomBytes`, `randomInt` and `pbkdf2`, `zlib` and `dns.lookup` run off the main thread, and complete in the order Node completes them.
- **Ordered builds with less work.** On x86-64 Linux the profiled run now records the plain program from outside and links the same objects again. A project can state its training command in `package.json` (`"scriptc": { "pgoRun": "<cmd>" }`); `--save` writes it there from `--pgo-run`.
- **Repeated work in loops is done once.** Where the compiler can prove it cannot be observed, a loop that makes the same call again reuses the earlier result or copies the bytes an earlier turn wrote. In a burst of thousands of `mysql2` sends this took CPU time from 5.53 to 3.79 ms a message; Node is still faster there, at 2.43 ms. With one message sent at a time, the same kind of server (REST, `mysql2`, LLVM) used 13.8% less CPU a message than Node (95% interval 7.7% to 20.0%), measured before the last of these copies.

### Changes

- **BREAKING: x86-64 programs now require an x86-64-v2 CPU** (SSE4.2 and POPCNT). On Intel processors from before Nehalem (2008) and AMD processors from before Bulldozer (2011) a program built by 0.3.0 stops with an illegal-instruction fault. aarch64 is unchanged.
- **A plain Linux build may run your training command.** When `package.json` states `scriptc.pgoRun` and the order file is missing or stale, `scriptc build` asks once for each command text and then runs it. It never does so in CI or without a terminal. `--no-pgo-train` turns it off and `--pgo-train` allows it for one build.
- **The loop reuse and byte copies above are on by default.** `SCRIPTC_CALLREUSE=0` turns all of them off; `SCRIPTC_BYTECOPY=0` and `SCRIPTC_TURNCOPY=0` turn off the copies alone. Library builds do not use them.
- **A request made with no agent keeps its connection**, as Node's global agent does. Before, every such request dialed again.
- No command-line flag was removed or renamed.

### Fixes

- **Sorting with a comparator is no longer quadratic.** Sorting 20,000 strings took 3.3 s (C backend) and 4.1 s (LLVM) with 0.2.0 and takes about 10 ms.
- **Programs that crashed or answered wrongly now answer as Node does:** reads and writes past the end of a `Buffer` or typed array; writes through a record that views a class instance; a thrown plain object, which lost its members at the `catch`; `assert` deep equality between a key holding `undefined` and a missing key; an `undefined` key written beside a conditional spread; an optional error `code`, which was not printed; the order in which `Promise.all` and `Promise.race` wake; and `import()` of a package that is not installed.
- **TLS.** A record could be sent twice or bytes lost when a write was pending, and a write could fail with `EPIPE` after a session ticket. Cipher suites are now offered in Node's order, and the `ciphers` option applies to the handshake.
- **Surrogate pairs** stay whole when two halves are joined and across regular expressions without the `u` flag.
- **`mysql2` no longer exits at startup when the database is unreachable**, and a Windows-only failure to compile a provenance dependency that uses `require` is fixed.
- **Memory.** Cycles through a value copied into `any` are collected, and an idle program returns more memory to the system.

### Known limits

- **Some programs still give a different answer from Node, with no diagnostic.** Records and casts: a member never written on an object built as `{} as Record<...>` does not compare equal to `undefined`; a cast or an object rest can drop keys the value has; a write to a nested member through a narrower record type may not reach the original. Objects through `any`: `in` on a primitive answers `false` instead of throwing; writing `name` on an `Error` held as `any` does not reach the typed value; `for-in` skips inherited enumerable accessors; `Object.prototype` does not report `constructor` as its own. A missed typed-array read stored in a `Map` does not compare equal to `undefined`. `server.listen()` after `server.close()` never calls back. On the C backend only, a rejected string reason prints as `[object Object]`.
- **Replacing built-in methods is not generally honoured.** A method replaced on `Buffer.prototype` in a JavaScript file is ignored with no diagnostic (in TypeScript the assignment is refused), and an own method put on a typed class instance stops the program at run time. A method replaced on a class prototype is also ignored in some programs, with no diagnostic.
- `new Function` with text known only at run time runs on an embedded JavaScript engine, linked only into programs that need it. `eval` is refused, even for constant text.

<!-- release:end -->

## 0.2.0

The first release since 0.1.2, covering about 3,500 commits. The three packages move together as before: `@scriptc-fork/compiler` pins `@scriptc-fork/runtime` exactly and `@scriptc-fork/scriptc` pins the compiler exactly.

### Features

- **More TypeScript and JavaScript compiles natively.** The static tier now lowers arrays of sync and async generators, variable-length tuples, `any[]`, a `Map` keyed by a union of mixed kinds, `WeakMap` over any key, TypeScript `export =` in an npm dependency's own `.ts` source served through provenance (a CommonJS package; in your own files `export =` is still refused), `AggregateError`, `process` stdio reads, `tty.isatty`, and method-only interfaces of dozens of members. Classes can be passed to untyped code and read back (`x.constructor`), and symbol-keyed properties live on boxed class instances. Node-version and environment probes (`process.version` comparisons and similar) fold at build time to the branch Node would take.
- **Much more of Node's runtime surface is implemented natively and checked against Node's own output.** This includes `util.inspect` with `compact`, `colors`, `showHidden` and `getters`; `Intl` and `toLocale*String` formatting from bundled ICU data and Node's zone history on every platform; `BigInt64Array`, `BigUint64Array` and `Uint8ClampedArray`; the Buffer-only methods; multi-byte `TextDecoder` labels; `Promise` statics and the `Promise` constructor as a value; `Proxy` traps that receive symbol keys; `Error.captureStackTrace`; `AbortSignal.throwIfAborted`; unconnected `net.Socket` lifecycle with `ref`, `unref` and keep-alive; objectMode streams; and `tls.checkServerIdentity` using Node's identity algorithm.
- **npm packages that publish no provenance attestation can still be compiled.** When the registry answers 404 for a package's attestation, its tarball is fetched (or read from a cache), checked against the integrity digest in the project's lockfile (`pnpm-lock.yaml`, `package-lock.json` or `npm-shrinkwrap.json`), and compiled from those verified bytes rather than from the `node_modules` copy. The build lists such a package as `npm-tarball://name@version`, so it cannot be mistaken for an attested source. A missing lockfile entry, an unobtainable tarball or a digest mismatch refuses the build with a message naming the package. Packages written in JavaScript behind a `.d.ts` are recognised from the installed tree itself (a declaration file with its `.js` beside it); there is no list of package names.
- **Profile-guided function ordering.** `scriptc build --pgo` records which functions a run executes and lays the next build out in that order; `--layout-profile` and `--layout-order` expose the two halves, and the compiler warns once when an order file has gone stale. Ordered builds link with `ld.lld` when GNU `ld` cannot apply the ordering file.

### Changes

- **The `--best-effort` flag is removed** from `scriptc build`. A construct the compiler cannot compile exactly is refused with a diagnostic instead of being compiled approximately.
- The compiler skips lowering when only the C compiler flags or the object order change, so flag-only rebuilds and `--layout-order` edits re-run just the C compiler and the link.
- Large reductions in memory and in runtime cost for typical programs: promises park their first waiter inline, closures and dynamic values carry smaller payloads, the cycle collector's pacing estimate counts shared strings, the allocator's heap is trimmed at idle, and many hot paths of the dynamic tier read straight from packed arrays. These change no program output.

### Fixes

- **A failed `fetch` rejects with its underlying error as the `cause`**, and network errors print in full, as Node does.
- **A TLS connection to an IP-literal host is verified against the certificate's IP entries** and raises Node's identity error, instead of failing differently.
- **Windows file paths are UTF-8 end to end.** opening, `stat`, `access`, `chmod`, creating, removing, renaming and resolving a path go through the wide CRT, and `rename` replaces an existing destination as libuv does.
- **`surface-manifest.json` is restamped with the version it ships under.** RELEASING.md step 2 requires `node scripts/sync-versions.mjs` and `pnpm manifest` after a bump; 0.1.1 and 0.1.2 skipped the restamp, so the committed manifest kept declaring `compilerVersion` 0.1.0 and `tests/harness/surface-manifest.test.ts` was red from 0.1.1 onward.
- Over a thousand further fixes to lowering, the runtime and both code generators are recorded one by one in the commit history, each with a test row compared against Node on the C and LLVM backends.

## 0.1.2

### Fixes

- **Import order between two attested checkouts no longer decides which version of a shared dependency is compiled.** Under `--provenance-sources`, each checkout's `tsconfig` `paths` aliases were merged into a single flat table per program, so two checkouts declaring the same specifier collided and the winner depended on which import the compiler reached first. On 0.1.1, swapping two import lines moved 347 of 350 modules of the zapo-rest driver into a different zapo-js checkout — at exit 0, with no diagnostic in either direction. Aliases are now scoped to the checkout that declared them, so a program that imports the same dependency from two attested sources compiles each against its own.

### Changes

- All three packages move together. `@scriptc-fork/compiler` pins `@scriptc-fork/runtime` exactly and `@scriptc-fork/scriptc` pins the compiler exactly, so publishing one alone strands consumers on the previous graph.

## 0.1.1

### Fixes

- **The published runtime no longer ships `vendor/.cache`.** The directory is in `.gitignore` and therefore in no commit, but `"files": ["vendor"]` pulled it into the npm tarball anyway — 328 of 796 published files and 20 of the 23 MB of `vendor`, carrying prebuilt `libmbedtls.a` and `libqjs.a` for two targets, 59 `.o` objects, and MSBuild `.vcxproj`/`.tlog` leftovers including two `-prof*` flavours that were artefacts of a performance session rather than release material. Two problems, not one: the package contained bytes present in no commit, so "the published artifact matches HEAD" was false for the runtime even with a clean working tree; and a consumer whose build hit the same cache key — same target, `x86_64-windows-gnu` — could link a library compiled on a developer's machine instead of building its own. A `!vendor/.cache` entry removes it: 12.4 MB to 7 MB, 796 files to 468, with quickjs-ng and all 456 `.c`/`.h` sources preserved, so nothing the compiler needs is lost.

### Changes

- All three packages bump together, for the same pinning reason recorded under 0.1.2.

## 0.1.0

First release of this fork under its own name.

### Changes

- **The three packages are published as `@scriptc-fork/runtime`, `@scriptc-fork/compiler` and `@scriptc-fork/scriptc`**, from `vinikjkkj/scriptc`, and no longer as upstream's `@scriptc/runtime`, `@scriptc/compiler` and `scriptc`. The installed command is still `scriptc`. Inside the packages the workspace dependencies are kept as aliases (`"@scriptc/runtime": "npm:@scriptc-fork/runtime@0.1.0"`), so a consumer's tree still contains `node_modules/@scriptc/compiler` and every import specifier resolves as before. See RELEASING.md.
- The version line moves to `0.1.0` to keep upstream's `0.0.x` line free and unambiguous. It carries the compiler work merged onto `main` since upstream `0.0.21`, which was developed without changelog entries; the commit history between the fork point and this release is the record.
- New at the repository root: `COMPILING-ZAPO.md`, a guide to compiling a zapo application with this compiler.

## 0.0.21

### Fixes

- **Contract integer attestations cover synthesized tagged-record payloads.** Integer slots declared on lowered payload paths such as `TextInputEvent_set_composition.cursor` and `Msg_audio_event.at` now carry compile-time write obligations, so fractional writes refuse instead of surviving until runtime encoding. Distinct inline records whose underscore-joined synthesized names collide now refuse instead of reusing the wrong table entry and dropping an obligation.
- Same-shaped contract integer slots with the same declared class now share one lowered proof obligation while retaining every source slot path in refusals. Differing-class collisions remain SC4009 until arm provenance can keep their assumptions distinct.

## 0.0.20

### Features

- **Contract sidecars accept TypeScript's read-only and named scalar vocabulary.** `readonly T[]` and `ReadonlyArray<T>` project as the same mutability-neutral slice as `T[]`, while aliases of `number`, `string`, `boolean`, and `Uint8Array` dissolve recursively to their primitive wire types across models, messages, helpers, and integer slots without adding phantom type-table entries.

### Fixes

- A local declaration, import, or type parameter named `Array`, `ReadonlyArray`, or `Uint8Array` remains the user's type instead of being mistaken for the same-spelled global and publishing the wrong slice or bytes contract.

## 0.0.19

### Fixes

- **Library integer slots compose with optional numbers.** A declared `number | null` or optional-number slot projects as `optional<i64>` and proves only its present numeric values across records, tagged-message payloads, and helper parameters/returns. When two sidecar paths collapse to the same structurally interned record field, the build now refuses with both paths instead of silently overwriting one proof obligation.

## 0.0.18

### Features

- **Top-level `await` compiles across the program's ESM graph.** Module evaluation follows Node 24's dependency ordering, one-time promise caching, cycle rooting, rejection precedence, and unsettled-module exit status 13 in both the LLVM and C backends. Dynamic imports of compiled modules await the same evaluation verdict.

### Fixes

- **`https.request(options, responseCallback)` compiles on the LLVM backend.** The options-object row now lowers the TLS verification and CA arguments through the same runtime ABI as the C backend, including response-callback ownership and event-loop liveness. The already-supported `http.request(options, responseCallback)` row is pinned alongside it.

## 0.0.17

### Fixes

- **The CLI builds and runs programs on Windows.** TypeScript's virtual filesystem now sees consistently slash-normalized Windows paths, default executable names carry the required `.exe` suffix for both native and cross-target Windows builds, and the workspace build command survives Windows shell quoting. A Windows CI lane pins the path regressions and drives `scriptc run` end to end.

## 0.0.16

### Fixes

- **Console output is visible promptly.** `console.log`, `process.stdout.write`, readline prompts, and writes from dynamic islands now submit their bytes before returning instead of retaining piped stdout until a later flush or normal exit. Live consumers see output as it happens, and output written immediately before `SIGKILL` matches Node instead of disappearing.
- **Native Linux builds link with host clang.** Linux host builds now expose the glibc declarations the runtime uses and place `libm` after every link input, fixing compile failures from missing declarations and link failures from GNU ld's left-to-right archive resolution. A native Ubuntu clang lane pins the complete static build.

## 0.0.15

### Features

- **Outbound native FFI.** `scriptc build --ffi <manifest>` binds exact signature-only TypeScript declarations to C ABI symbols and links the manifest's archives, objects, and system libraries into the executable — no runtime symbol lookup and no dynamic engine at the boundary. The strict versioned manifest covers numeric, boolean, UTF-8 string, and byte-span parameters plus scalar and void returns; both backends lower the calls, and `scriptc coverage` recognizes the same bindings.

### Fixes

- FFI profiles validate every configured binding before emit, including unused and shadowed declarations, and reject uninhabited `never` slots instead of letting TypeScript's control-flow assumptions disagree with a returning native function. A same-named local function remains ordinary TypeScript, while missing symbols and other native link failures surface as bounded SC5004 diagnostics rather than internal compiler errors.

## 0.0.14

### Fixes

- **Clients resolve hostnames.** The http, https, TLS and HTTP/2 clients resolved nothing before dialing, so a request to any name came back ENOTFOUND and only literal addresses worked. Only the dial takes the resolved address — the original name stays on the request, which is what the Host header carries and what SNI and certificate verification see. `net.connect(port, hostname)` still refuses to resolve: Node's async lookup semantics on that surface are their own piece of work.
- **The URL-string form of the http and https clients compiles**, along with the URL-object form, which reads as its href through the same parse. The declarations only described the options record, so `http.get("http://host/path")` — the first thing a client written from scratch reaches for — was a type error rather than a request. An unparsable input is the WHATWG `Invalid URL` TypeError and a scheme that is not the calling module's is `ERR_INVALID_PROTOCOL`, both catchable, both matching Node instead of silently upgrading the dial. Both rows run on the LLVM backend, as do the TLS CA-store entries, which moves the CA-store corpus off the C lane with identical output.
- **`scriptc -v` prints the version** instead of crashing on an attempt to read `-v` as an entry file, and an unknown flag or a missing flag value prints one line naming what was wrong followed by usage, in place of a Node stack trace.

## 0.0.13

### Features

- **Dyn values run the engine's own operations**: a value held in `unknown` that came from the embedded engine now answers keyed reads and writes, calls and method dispatch, the `Object` statics, and `??` by running them in the engine — so it answers exactly what Node answers instead of meeting a fence. Scalars normalize at the wrap, composites stay engine values by reference, and a value that crosses into the checked-dynamic tree and back is the same value it was.
- **`http.Agent` and `https.Agent` compile**, with real connection accounting: literal option parsing, `getName`, `destroy`, the `sockets`/`requests`/`freeSockets` snapshots, a settable `defaultPort`, and `maxSockets` that actually holds — over-limit requests defer their dial and queue. The request path threads the agent on both emissions. `keepAlive: true` refuses with the pooling fence named.
- **The HTTP and socket compatibility surface widens**: `flushHeaders`, `getHeaders`, `setTimeout`, `cork`/`uncork` with a real `writableCorked` counter and coalescing flush, `writeHead`'s raw-array form, `write`/`end` encodings and deferred callbacks, `pause`/`resume` with buffered drain, `destroySoon`, `end(cb)`, `setNoDelay`, and the `destroyed`/`readable`/`bytesWritten`/`res.req` reads — on both the typed lane and dyn receivers. Strict equality over runtime handles is pointer identity, as it is in JS.
- **Crypto introspection, the TLS CA store, and the http2 tail**: `getFips` and the cipher/hash/curve name lists bake at the call site; `getCACertificates`/`rootCertificates`/`setDefaultCACertificates` land in their own unit behind their own link gate, so a binary that only reads the trust anchors never pulls mbedTLS; `http2.createSecureServer` grows the eager request handler and the runtime options record; `process.on`/`off` cover `unhandledRejection` and `rejectionHandled`.
- **Library archives are verified across targets** (`SCRIPTC_CROSS=1`): every library profile cross-builds for aarch64-linux, x86_64-linux, x86_64-windows, and x86_64-macos on both emissions, and each archive is checked for symbol exactness, the ambient audit in both spellings, and probe linkability against the target's libc.

### Fixes

- `process.env.PORT || 3000` compiled and then threw at runtime. tsc builds a logical operator's result by dropping the left's falsy arms, so coercing the left into that result before the truthiness test retagged an arm the test was about to rule out; `||` now tests the left in its own type and retags only on the truthy branch, where those arms are gone. The left still evaluates exactly once and the right stays lazy.
- Windows library archives carried undefined references no embedder link could resolve — the win32 libc shim unit now joins the archive for windows triples. Host archives are unchanged byte-for-byte.
- Bytes written to a socket whose dial had not started — the agent's `maxSockets` queue, or a caller lookup still in flight — were silently dropped, hanging the exchange. They buffer and flush at establishment.
- The CA-store surfaces demote the determinism attestation and can now be denied by a profile: three rows, one per Node spelling, since denying a read of the trust anchors is a different decision from denying their replacement.

## 0.0.12

### Features

- **Engine-held values iterate**: `for-of`, destructuring, and spread over values born in the embedded engine ride the engine's own iterator protocol with V8's exact error spellings, and `for-of` over any dynamic value lowers generally. Compiled promises cross into the engine as thenables; `Promise.all` over mixed compiled-and-engine entries runs the engine's own combinator, and engine-array fulfillments settle by reference.
- **Bare `module` resolves the builtin** exactly like `node:module` — the builtin wins over any same-named installed package, matching Node.

### Fixes

- `stream.pipeline` argument validation throws Node's synchronous `ERR_INVALID_ARG_TYPE` for provably-invalid stages in every position instead of crashing the compiler on an internal marker; accepted-but-uncompiled sources refuse naming what Node accepts.
- Integer-slot attestations record `u64` as `u64` (the wire-format flattening now applies only where the frozen schema requires it), and declared model-field classes obligate every write — init, update arms, helpers — to the same prove-or-refuse check as export slots.
- The 0.0.11 restore's written-binding decline was wider than its rationale, and two carve-outs bring the lost shapes back: a written binding whose declared type has no static mapping keeps the compiling no-storage trap claim, and a statement-position assignment whose right side provably throws before the write no longer counts against the claim.
- A class extending a base the compiler itself rejected now fails the build eagerly with the base's real blocker — the deferred fence compiled a binary that refused at startup where Node runs on. Leaf rejected classes keep the runtime-deferral story.
- A stale remnant of the island-literal fence answered `typeof` and `.length` wrongly for poisoned members; reads now fail with the captured diagnostic.

## 0.0.11


### Features

- **Profiles declare integer boundary slots**: library exports may class parameters and returns `i64`/`u64`, and the compiler proves integrality and range for every value that can reach them — or refuses with the slot path, the failed obligation with evidence, and the concrete fix. Proven returns cross as exact machine integers; a bounded counter loop proves its exact range; `x | 0` is a proof by the ToInt32 contract. Semantics stay f64 everywhere inside the program.
- **Library fences cover the whole ambient surface**: the Date, performance, and process families join the surface manifest as fenceable ids, so a profile can deny every surface the determinism attestation knows — full fences now imply a deterministic attestation by construction. The attestation itself tightened: six live ambient reads it previously missed now demote it. Profile roots refuse unknown keys.
- **Subclasses override `emit`**: the wrap-and-forward pattern (`emit(event, ...args)` delegating to `super.emit`) compiles with Node's dispatch, error-event, and super-chain semantics, monomorphized per event.
- **Stream timing matches Node's tick order**: stream emissions interleave with `process.nextTick` in enqueue order — Node's order — instead of draining after user ticks; stream emitters model the event-key shape that governs `eventNames()` order; `push(string)` honors `defaultEncoding` with Node's unknown-encoding errors.
- **`node:stream/consumers` compiles statically** (`text`/`json`/`buffer` with Node's settle timing and rejection set), and **`createRequire` erases at compile time** — builtin specs become static imports, relative JSON bakes as the validated document, npm packages resolve their CJS arms under `--dynamic`, and unresolvable names throw Node's catchable `MODULE_NOT_FOUND`.

### Fixes

- The two 0.0.10 crash classes are fixed and its seven behavior regressions restored: collect-phase probes recover from rejected constructs instead of crashing, and the no-storage binding families claim statement declarators only.
- `Buffer.slice`/`subarray` and `TypedArray.subarray` are true aliasing views — mutating through a view silently computed wrong bytes before.
- Math.trunc and Math.ceil compile statically.


## 0.0.10

### Features

- **Engine-held values flow through dynamic code**: values born in the embedded engine now cross into `unknown`/`object`-typed slots and back — `typeof`, strict equality, `String()`, keyed reads and writes, calls, and method dispatch route through the engine (its own prototypes run, JS-exact), with reference-preserving identity on the round trip. Unions like `string | object` compile wholesale into the checked-dynamic representation, and nullish coalescing and optional chains work on every dynamic value. Operations not yet routed fail loudly by name — the boundary's silent wrong answers (`typeof` misreporting, phantom `.length`) are gone.
- **`Object.create(null)`, array `entries()`/`keys()`, and variadic `Object.assign`**: real null-prototype dictionaries with Node's inspect/`toString`/comparison behavior (the dynamic tier delegates to the engine's own `Object.create` for live prototypes); live index-walking pair iterators; `Object.assign(target, ...sources)` with JavaScript's exact evaluation order and V8's position-dependent error texts.
- **Erased ambient declarations behave like Node**: chains rooted in `declare`d values compile and throw the catchable `ReferenceError` Node produces at first touch; never-read unmappable bindings vanish; nullish-cast bindings answer Node's exact `TypeError` on member access; assertion-shaped generic signatures monomorphize per call.
- **Misuse of fs, net, dgram, tls, and stream APIs throws Node's validation ladders**: argument checks run in Node's order with `ERR_*` codes and message-exact texts; `fs.exists` is genuinely async (including its no-error-argument wart), and `mkdtempSync` and `lchmod` are real.
- **Keyed writes land on dynamic receivers** (`bag[key] = value` on objects built up dynamically, with `ToPropertyKey`-exact key handling), and array destructuring walks dynamic sources with V8's exact non-iterable error wordings.
- **Library mode: profiles deny surfaces by manifest id** — a `fences` array refuses fenced surfaces reached by the compiled graph, with the profile's guidance attached as a visibly-attributed note; teachings generalize to any refusal; fence evaluation reads the same dead-stripped graph as the determinism attestation, so full fences imply a deterministic attestation by construction.

### Fixes

- Mixed engine-vs-native `deepStrictEqual` comparisons fence loudly instead of fabricating a failure result.
- The LLVM code generator marshals dynamic values in `jsMarshal` positions identically to the C backend (a latent gap).
- Concurrent plain and sanitized test-suite runs no longer race each other's scratch directories (a test-infrastructure fix).


## 0.0.9

### Features

- **API misuse throws Node's exact errors**: argument-validation ladders on Buffer (`compare`/`equals`/constructors), URLSearchParams (WHATWG brand checks, arity, ToPrimitive coercion running user `toString`/`valueOf`), the max-listeners family, and range checks across bytes/fs — `ERR_INVALID_ARG_TYPE`, `ERR_OUT_OF_RANGE`, and `ERR_MISSING_ARGS` with Node's message texts, catchable and assertable.
- **Strings destructure**: array patterns over strings split by code point (positions, holes, defaults, rest, nesting, for-of heads); destructured built-in globals (`const { subtle } = globalThis.crypto`) bind with Node-agreeing identity.
- **Spread arguments land anywhere**: `f(...args)` outside typed rest slots builds the argument list with JavaScript's exact evaluation order on both backends, including under `--dynamic`, with V8's spread-TypeError texts for non-iterable sources.
- **Record shapes widen further**: hybrid declared-plus-index-signature records width-coerce in both directions; index signatures carry function, Map, and Set values (the command-registry pattern); per-field lifts cover `unknown` destinations, upcasts, and function adapters.
- **DataView setters, `Object.is`, and an exact Intl slice**: the full DataView setter family; fresh ArrayBuffers erase into zero-filled views; `Object.is` with the spec's SameValue; `new Intl.NumberFormat("en-US").format()` and `toLocaleString("en-US")` print byte-identically to Node without linking ICU.
- **`stream/promises` compiles statically**, and out-of-scope modules (`v8`, `domain`, `node:sqlite`, Node's underscore-internals) refuse with reasons instead of a generic unsupported-module message.
- **Bundler interop**: esbuild's `__toESM(require(...))` external-dependency wrapper compiles statically under `--npm-static`, with build-time `.default` semantics matching Node's interop rules; unrecognizable variants degrade to the embedded engine with the construct named.
- **Library mode**: runtime-detected traps deliver the structured teaching encoding unconditionally (code, trapping symbol, optional profile remediation); bare npm specifiers compile statically when eligible or refuse with the failed bar named.

### Fixes

- The C code generator compiles with strict aliasing disabled: the refcounted object header is accessed through base- and derived-typed views by design, and optimizer type-based alias analysis could elide refcount updates, freeing objects still in use. The LLVM lane was unaffected.
- `Promise.reject` with an untyped reason no longer crashes the LLVM code generator; rest-parameter arrows forwarding their rest via spread no longer trip an internal error.
- Two readable-stream lifecycle bugs: the `emittedReadable` flag now clears at Node's moment, and absent-size reads clear pending state correctly.
- String-typed `'data'` listeners (the `setEncoding` shape) received raw byte headers as string content on sockets, http requests, and http2 streams; they now decode UTF-8 correctly.


## 0.0.8

### Features

- **Destructuring completes its static surface**: nested patterns and property/element targets in assignment position (`[c.x, c.y] = arr`, `({ a: rec.f } = o)`) with JavaScript's exact evaluation order, destructuring from class instances (getters called once per element), rest over class instances packing the inheritance chain in Node's key order, and defaults on destructured accessor results.
- **The monomorphization frontier widens**: `keyof`-constrained generics specialize per literal key (`pick<T, K extends keyof T>` and keyed writes), generic methods called through interface-typed receivers compile against the proven class, and generic-signature annotations, aliases of generic functions, and generic arrow initializers all monomorphize per pinned signature.
- **`#private` statics resolve through class values**: `X.#m()` calls, const-bound class expressions with static initializers, decorated class names, and aliases of the class all reach static private members when the receiver provably holds the declaring class.
- **Named type-shape diagnostics**: the former catch-all "unsupported type" diagnostic splits into SC2005 (generic call signatures), SC2006 (index-signature shapes), SC2007 (overloaded function types), SC2008 (unresolved intersections), and SC2009 (a supported shape whose named component is the blocker — the message points at the exact offending piece).
- **Library builds speak the structured trap encoding**: trap messages carry a diagnostic code, the trapping export's symbol, and optional profile-supplied remediation inside the frozen sink signature, degrading gracefully to plain text; contract sidecars refuse order-ambiguous type declarations (multi-site merging, conditional/mapped types) with teachings naming every site, and spread-composed unions pin depth-first declaration order.
- **Broader dynamic-tier interop**: `Object.hasOwn`/`Object.assign` on records and engine values, runtime-keyed writes to fixed shapes, regex union arms with `instanceof RegExp` narrowing, tagged templates receiving a real `TemplateStringsArray`, getters and spreads in island object literals, and JavaScript variadics binding the engine's arguments array.

### Fixes

- Arrays that grow from an empty `any[]` no longer break compilation under `--dynamic` when they flow into typed array methods (`map`/`filter`/`forEach` and family).
- A latent double-getter-call in destructuring defaults over accessor results is fixed.


## 0.0.7

### Features

- **Library builds emit a contract sidecar**: a profile that declares a sidecar path gets a deterministic `*.contract.json` beside the archive — exported symbols with marshalled signatures, record/union type tables in declaration order, and a 64-bit build id that is also readable from the archive itself through synthesized constant getters (safe to call before init and after a trap). Two builds of the same tree produce byte-identical sidecars, so embedder tooling can diff contracts mechanically.

### Fixes

- Comparing a union value against `null` or `undefined` when the union has no such arm now answers the constant the type system already knows (`false` for `===`, `true` for `!==`) instead of trapping at runtime; `switch` cases on absent unit arms fold the same way. The scrutinee is still evaluated exactly once.
- Programs using `net` auto-select-family timeouts no longer fail at link on the default backend: the code generator's symbol table spelled two runtime symbols differently than the runtime defines them. The ABI audit now verifies every runtime symbol the code generator can emit against the runtime header, so this class of skew fails in CI rather than at a user's link step.

## 0.0.6

### Features

- **Recursive types compile statically**: self-referential interfaces (`interface TreeNode { label: string; children: TreeNode[] }`), mutually recursive types, and recursive unions — the AST/tree/linked-list class — now map to native representations. Cyclic values are collected by the cycle collector; `JSON.stringify` on a cyclic value throws V8's exact circular-structure error; `console.log` prints Node's circular reference markers; `JSON.parse(x) as T` validates recursive shapes with path-exact failures.

## 0.0.5


### Features

- **Library mode**: `scriptc build --lib --profile <profile.json>` compiles a TypeScript module set into a linkable static archive exporting profile-declared C symbols — marshalled scalar/string/bytes signatures, a re-runnable init entry, panic-to-sink routing instead of aborts, and a cycle-collection entry. The emitted archive links against nothing but libSystem, creates no threads, and installs no signal handlers; conformance fixtures drive both code generators from a real C host.
- **Bundler-emitted CommonJS packages work with `--npm-static`**: getter-table and star re-export plumbing now types its named exports from the same name set Node's lexer sees, and a package whose shipped code still breaks the typecheck falls back to the embedded engine with a note naming why — never a failed build.

### Fixes

- Two compile-time crashes on unusual shipped-JavaScript shapes (probe reads that mutated locals, captures through non-lifted functions) now compile or fence with a named diagnostic.

## 0.0.4


### Features

- **`console.log` prints every inspectable shape**: arrays, records, Maps/Sets, class instances, `undefined`/`null`, Buffers, and unions — each non-scalar argument renders through the same machinery as `util.inspect`, matching Node's console semantics exactly (string union arms print raw, format-string first arguments keep `util.format` behavior).
- **The `#private` members chain**: private fields, instance and static methods, accessors, generator methods, and `#x in obj` brand checks all compile, with Node's lexical binding and brand semantics.
- **`node:querystring` compiles statically**: the full legacy surface (`parse`, `stringify`, `escape`, `unescape`) with Node's exact separator, `maxKeys`, and malformed-escape behavior.
- **Command-table and generic-member patterns**: `as const` option tables with `String`/`Number`/`Boolean` constructor values, generic arrow instance fields, async generic methods and statics, and definite-assignment (`field!`) declarations all lower.
- **Object literals widen per-field into union arms**: the reducer-action pattern — a literal whose fields fit exactly one arm of a contextual union — now compiles.
- **The `performance` global**, `Response.headers`/`arrayBuffer()`/`bytes()`, and `Math.max`/`Math.min` at any arity.
- **Workspace members install-agnostic**: monorepo siblings classify identically whether the package manager symlinks or copies them into `node_modules`.

### Fixes

- Whole-program IR validation over large mixed static/dynamic graphs no longer surfaces internal errors: island values entering typed intrinsic slots are validated at the boundary, and `any`-typed values dispatch through the checked-dynamic machinery.
- `JSON.stringify` of a dynamic value holding `undefined` now prints identically on both backends.
- Loose equality between same-kind operands lowers as strict equality.
- The limitations page documents the type surface: where scriptc's ambient world is narrower than stock TypeScript's, and what diagnostics point at instead.

## 0.0.3

### Features

- **Surface manifest**: each release now ships a machine-readable `surface-manifest.json` — the language and stdlib surface the static tier compiles at that version, with stable per-entry ids so tooling can diff two releases mechanically. Every non-static entry carries the diagnostic code the compiler raises for it. Attached to the GitHub release and shipped inside `@scriptc/compiler` as `@scriptc/compiler/surface-manifest.json`; regenerate with `pnpm manifest`.

## 0.0.2

### Features

- **`Number(aString)` compiles statically**: the full ECMAScript ToNumber string grammar (whitespace forms, hex/octal/binary literals, `Infinity`, exponents, trailing-garbage → `NaN`), verified bit-exact against Node on one million fuzzed strings. Unary `+` on strings and `%d` formatting over strings ride the same lowering; `parseFloat(aString)` compiles statically with its own longest-prefix grammar.
- **`Array.from(aString)` and `[...aString]` compile statically**: strings split by code points, so astral characters stay whole — exactly the string iterator's walk.
- **Bare `'.'` and `'..'` import specifiers** resolve as relative directory imports, and default imports of supported Node builtins (`import fs from "node:fs"`) pass type checking under the project's own interop settings.
- **Workspace-linked packages** register before the type-check gate, so pnpm-workspace monorepos analyze without their sibling packages' shipped JavaScript gating the build.

### Fixes

- `scriptc coverage` now renders the same diagnostics a build prints — code frames included — when analysis stops on type errors or import fences, instead of a bare summary line.
- The LLVM backend's runtime declarations are now mechanically checked against the C runtime's prototypes at test time; two latent signature mismatches were found and fixed.
- Import-cycle admission accepts declaration-only initialization windows whose calls resolve entirely to declaration files, widening the set of legal ESM cycles that compile statically.

## 0.0.1

### Features

- **The CLI**: `scriptc build` compiles a TypeScript or JavaScript entry point into a self-contained native executable, `scriptc run` builds and runs it in one step, and `scriptc coverage` reports statement by statement what compiles statically and which specific constructs block, each with a diagnostic code.
- **The static tier**: programs compile to native code with no JavaScript engine in the binary. Type checking is the real TypeScript compiler; what compiles behaves byte-for-byte like Node, enforced by a differential test corpus.
- **`--dynamic`**: an embedded JavaScript engine (quickjs-ng) executes what cannot compile statically. Values crossing back into static code are validated at runtime, so a mismatched type throws a catchable `TypeError`. Static remains the default; a binary never silently grows an engine.
- **npm dependencies** (with `--dynamic`): packages resolve with Node's own resolution algorithm, typecheck against their shipped `.d.ts`, and their JavaScript is embedded into the binary at build time. Binaries never read `node_modules` at runtime.
- **Platforms**: macOS arm64 is the primary platform; Linux and Windows binaries build by cross-compilation, each verified by its own differential test lane.
