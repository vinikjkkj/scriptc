import { afterEach, expect, test, vi } from "vitest";
import { CEmitter, emitModule, type ScopeEntry } from "../src/backend/emission/emitter.js";
import { emitLlvmModule, LlEmitter } from "../src/backend/llvm/emitter.js";
import { DYN, VOID, type IrExpr, type IrModule, type SrcLoc } from "../src/ir/nodes.js";

/* A local declared by a statement inside an expression need not be declared on every pass through the block around it. The emitters either
 * release it where the expression ends, or leave NULL behind each release by the block; the verifier refuses anything else. */

const loc: SrcLoc = { file: "cond.ts", start: 0, end: 0 };
const undef = { kind: "dynFrom", value: { kind: "unitLit", type: { kind: "undefinedT" }, loc }, type: DYN, loc } as unknown as IrExpr;
const x: IrExpr = { kind: "varRef", localId: "x.0", type: DYN, loc };

/** `void (const x = undefined, x); x;`: x is read past the expression that declares it, so the function's block owns it. */
const escaping: IrModule = {
  irVersion: 4,
  sourceFile: "cond.ts",
  entry: "__main",
  functions: [
    {
      name: "__main",
      params: [],
      returnType: VOID,
      locals: [{ id: "x.0", name: "x", type: DYN, mutable: false }],
      body: [
        { kind: "exprStmt", expr: { kind: "seqExpr", stmts: [{ kind: "varDecl", localId: "x.0", init: undef, loc }], result: x, type: DYN, loc }, loc },
        { kind: "exprStmt", expr: x, loc },
      ],
      loc,
    },
  ],
} as unknown as IrModule;

afterEach(() => {
  vi.restoreAllMocks();
});

/** Register locals as the emitter does, then forget the reset: what a new way into an expression that skips the marking would leave. */
function forgetReset(proto: object, method: string): void {
  const target = proto as Record<string, (localId: string, entry: ScopeEntry) => void>;
  const real = target[method]!;
  vi.spyOn(target, method).mockImplementation(function (this: unknown, localId: string, entry: ScopeEntry) {
    real.call(this, localId, entry);
    delete entry.reset;
  });
}

test("a block that releases a local declared inside an expression resets it", () => {
  expect(emitModule(escaping)).toMatch(/x_0 = NULL;/);
  expect(emitLlvmModule(escaping)).toMatch(/store ptr null/);
});

test("the planted case: without the reset the emission is refused, in both backends", () => {
  forgetReset(CEmitter.prototype, "declare");
  forgetReset(LlEmitter.prototype, "declareLocal");
  expect(() => emitModule(escaping)).toThrow(/declared inside an expression/);
  expect(() => emitLlvmModule(escaping)).toThrow(/declared inside an expression/);
});
