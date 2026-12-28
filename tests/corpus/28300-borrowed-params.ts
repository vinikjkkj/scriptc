// Borrowed parameters: a refcounted parameter nothing writes is read, not owned (ir/borrow-params.ts). Each block is one way the value could
// die under the callee or be released twice; the output must be Node's and the sanitizers quiet.
type Box = { name: string; items: string[] }

let fixedSink: string[] = []
const kept: Box[] = []

function len(s: string): number {
    return s.length
}

function twice(a: string[], b: string[]): number {
    b.push(a[0] + "!")
    return a.length + b.length
}

function keep(b: Box): void {
    kept.push(b)
}

function give(b: Box): Box {
    return b
}

function capture(b: Box): () => string {
    return () => b.name
}

function reassigned(s: string): string {
    s = s + "-changed"
    return s
}

function withDefault(s: string, t: string = s + "-default"): string {
    return t
}

function thrower(b: Box, n: number): number {
    if (n > 1) throw new Error("over " + b.name)
    return len(b.name) + n
}

function emptyThen(list: string[], holder: Box): number {
    holder.items = []
    return list.length
}

function dropGlobal(list: string[]): number {
    fixedSink = []
    return list.length + list.join("").length
}

function rec(s: string, n: number): string {
    return n === 0 ? s : rec(s, n - 1) + s.charAt(0)
}

async function later(b: Box): Promise<string> {
    await Promise.resolve()
    return b.name
}

function make(i: number): Box {
    return { name: "box" + i, items: ["a" + i, "b" + i] }
}

function run(): void {
    const local = "abc" + Date.name
    console.log(len(local), len("lit"), len(local + local), local)

    const arr = ["x" + local]
    console.log(twice(arr, arr), arr.join(","))

    for (let i = 0; i < 3; i++) keep(make(i))
    const mine = make(7)
    keep(mine)
    keep(mine)
    console.log(kept.map((b) => b.name).join(), mine.items.join())

    const given = give(make(8))
    const again = give(given)
    console.log(given.name, again.items.length)

    let held = make(9)
    const f = capture(held)
    held = make(10)
    console.log(f(), held.name)

    console.log(reassigned(local), local)
    console.log(withDefault(local), withDefault(local, "given" + 1))

    let caught = ""
    const t = make(11)
    for (let i = 0; i < 4; i++) {
        try {
            console.log(thrower(t, i), thrower(make(i), i))
        } catch (e) {
            caught += (e as Error).message + ";"
        }
    }
    console.log(caught, t.name)

    const holder = make(12)
    console.log(emptyThen(holder.items, holder), holder.items.length)

    fixedSink = ["p" + 1, "q" + 2]
    console.log(dropGlobal(fixedSink), fixedSink.length)

    let moving = "m" + 1
    console.log(len(moving) + len((moving = "longer" + 2)), moving)

    const asValue: (s: string) => number = len
    console.log(asValue(local), [local, "de"].map(len).join())

    console.log(rec("r" + 1, 4))
    console.log(twice(["solo" + 1], ["other" + 2]))

    let chain = make(13)
    for (let i = 0; i < 50; i++) {
        chain = give(chain)
        keep(give(make(i)))
    }
    console.log(chain.name, kept.length)

    later(make(14)).then((s) => console.log("later", s))
}

run()
run()
console.log(kept.length)
