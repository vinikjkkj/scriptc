// Borrowed parameters, second set: the places a borrowed argument could lose its last owner while the callee runs, and the bodies that must
// never borrow (async, generator: the frame outlives the call).
type Node = { name: string; list: string[]; child: { name: string } | null }

const make = (i: number): Node => ({ name: "n" + i, list: ["x" + i, "y" + i], child: { name: "c" + i } })

// async and generator parameters: the caller drops its only reference before the body reads them
async function asyncRead(n: Node, s: string): Promise<string> {
    await Promise.resolve()
    await Promise.resolve()
    return n.name + s
}

function* genRead(n: Node, s: string): Generator<string> {
    yield n.name
    yield s + n.list.join()
}

// a captured local reassigned during the call
let swap: () => void = () => {}
function useAfterSwap(a: string[], n: Node): string {
    swap()
    return a.join() + n.name
}

// a module variable passed as an argument and reassigned by the callee through another function
let moduleList: string[] = ["m" + 1]
let moduleNode: Node = make(100)
function resetModule(): void {
    moduleList = ["m" + 2]
    moduleNode = make(101)
}
function readModule(list: string[], n: Node): string {
    resetModule()
    return list.join() + n.name
}

// an argument read from a field or an element the callee overwrites
function clearField(list: string[], owner: Node): string {
    owner.list = ["new" + owner.name]
    return list.join()
}
function clearElement(s: string, arr: string[]): string {
    arr[0] = "gone" + arr.length
    arr.length = 0
    return s + s.length
}
function clearChild(child: { name: string }, owner: Node): string {
    owner.child = null
    return child.name
}

// recursion, mutual recursion, tail position
function down(n: Node, k: number): string {
    return k === 0 ? n.name : down(n, k - 1)
}
function even(s: string, k: number): string {
    return k === 0 ? s : odd(s, k - 1)
}
function odd(s: string, k: number): string {
    return k === 0 ? "odd " + s : even(s, k - 1)
}
function tail(a: string[]): string {
    return a.join("-")
}
function outer(a: string[]): string {
    return tail(a)
}

// a throw with a borrowed and an owned argument mixed (the second parameter is written, so it stays owned)
function mixed(borrowed: Node, owned: string, k: number): string {
    owned = owned + borrowed.name
    if (k % 2 === 1) throw new Error("mixed " + owned)
    return owned
}

// a parameter replaced outright: borrowing it would release the caller's only reference
function replaced(list: string[]): number {
    list = ["other" + 1, "other" + 2]
    return list.length
}

function run(): void {
    let n = make(1)
    const p = asyncRead(n, "!" + 1)
    n = make(2)
    p.then((v) => console.log("async", v, n.name))
    asyncRead(make(3), "?" + 3).then((v) => console.log("async", v))

    let g = make(4)
    const it = genRead(g, "s" + 4)
    g = make(5)
    console.log(it.next().value, it.next().value, g.name)

    let cap = ["cap" + 1]
    let capNode = make(6)
    swap = () => {
        cap = ["cap" + 2]
        capNode = make(7)
    }
    console.log(useAfterSwap(cap, capNode), cap.join(), capNode.name)

    console.log(readModule(moduleList, moduleNode), moduleList.join(), moduleNode.name)

    const o = make(8)
    console.log(clearField(o.list, o), o.list.join())
    const arr = ["e" + 1, "e" + 2]
    console.log(clearElement(arr[0]!, arr), arr.length)
    console.log(clearChild(o.child!, o), o.child === null)

    console.log(down(make(9), 20), down(o, 3))
    console.log(even("s" + 1, 7), odd("t" + 1, 4))
    console.log(outer(["a" + 1, "b" + 2]), outer(o.list))

    let caught = ""
    const keep = make(10)
    for (let k = 0; k < 6; k++) {
        try {
            console.log(mixed(keep, "lit" + k, k), mixed(make(k), "tmp" + k, k))
        } catch (e) {
            caught += (e as Error).message + ";"
        }
    }
    console.log(caught, keep.name)

    const mineOnly = ["only" + keep.name]
    console.log(replaced(mineOnly), mineOnly.join(), mineOnly.length)
}

run()
run()
