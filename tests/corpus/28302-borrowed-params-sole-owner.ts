// Borrowed parameters, third set: inside the callee a value the caller still holds can have a count of one. Every shortcut taken on a sole
// owner must still see a value it may not change: the caller reads it again after the call.
function appendTail(s: string): string {
    return s + "-tail"
}
function chain(s: string): string {
    return s + "<" + s + ">" + s.length
}
function template(s: string): string {
    return `${s}|end|${s.length}`
}
function method(s: string): string {
    return s.concat("-m", "-n") + s.padEnd(s.length + 2, ".") + s.repeat(1)
}
function viaLocal(s: string): string {
    let copy = s
    copy += "-grown"
    return copy
}
function viaField(box: { s: string }): string {
    let t = box.s
    t += "-t"
    box.s += "-own"
    return t
}
function dynAdd(v: unknown): string {
    return String(v) + "-dyn"
}
function mutateDyn(v: unknown): void {
    if (Array.isArray(v)) v.push(99)
}
function crossAlias(a: number[]): void {
    const same = a
    mutateDyn(same)
}
function crossLocalThenRead(n: number): string {
    const made = [n, n + 1]
    crossAlias(made)
    return made.join()
}
function arrays(a: string[]): string {
    const m = a.map((x) => x)
    m.push("m")
    const f = a.filter(() => true)
    f.push("f")
    const c = a.concat("c")
    const s = [...a, "s"]
    return m.join("") + f.join("") + c.join("") + s.join("")
}
function spreadRecord(r: { k: string; n: number }): string {
    const o = { ...r, n: r.n + 1 }
    o.k += "!"
    return o.k + o.n
}
function bytes(b: Uint8Array): string {
    const c = b.slice()
    c[0] = 200
    const d = b.subarray(1)
    return c.join() + "/" + d.join()
}

function run(seed: number): void {
    // long results keep spare capacity, which is what an in-place append needs
    let big = "s" + seed
    for (let i = 0; i < 12; i++) big += "0123456789012345678901234567890123456789012345678901234567890123"
    const small = "x" + seed + "y"
    for (const s of [big, small]) {
        const before = s.length
        const own = s + "|" + seed
        console.log(appendTail(s).length, chain(s).length, template(s).length, method(s).length, viaLocal(s).length, s.length === before)
        console.log(appendTail(own).slice(-12), own.length, own.slice(-5))
        console.log(viaLocal(own).slice(-12), own.slice(-5))
        const box = { s: own + "b" }
        console.log(viaField(box).slice(-6), box.s.slice(-8))
        console.log(dynAdd(own).slice(-8), own.slice(-3))
    }
    console.log(crossLocalThenRead(seed))
    const direct = [seed, seed + 2]
    crossAlias(direct)
    console.log(direct.join())
    const list = ["l" + seed, "m" + seed]
    console.log(arrays(list), list.join())
    const rec = { k: "k" + seed, n: seed }
    console.log(spreadRecord(rec), rec.k, rec.n)
    const u = new Uint8Array([seed, 2, 3])
    console.log(bytes(u), u.join())
}

run(1)
run(2)
