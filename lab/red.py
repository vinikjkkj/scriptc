def edit(p, a, b):
    s=open(p,'rb').read().decode(); nl='\r\n' if '\r\n' in s else '\n'; s=s.replace('\r\n','\n')
    assert s.count(a)==1,(p,a); open(p,'wb').write(s.replace(a,b).replace('\n',nl).encode())
# the ordering removed: the link list, the C emitter's order of the literals and the LLVM one
edit('packages/compiler/src/backend/cc.ts', 'lits = hotLiteralNames(texts, programFiles[0]?.endsWith(".ll") ? "llvm" : "c", order);', 'lits = hotLiteralNames(texts, programFiles[0]?.endsWith(".ll") ? "llvm" : "c", order).filter(() => false);')
edit('packages/compiler/src/backend/emission/emitter.ts', 'const literalEntries = layout === undefined || litCols.size === 0 ? [...this.literals] : hotFirst([...this.literals], (e) => e[1], litCols);', 'const literalEntries = [...this.literals]; void hotFirst;')
edit('packages/compiler/src/backend/layout-order.ts', '  const LIT_DEF = /^@(sc_lit_\\d+) = internal constant /;', '  const LIT_DEF = /^@(sc_lit_NONE\\d+) = internal constant /;')
