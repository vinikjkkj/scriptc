// lab: 100 batches of 1000 awaits on a promise whose resolve is called
import { readFileSync } from "node:fs"
function rssKB(): string {
    const line = readFileSync("/proc/self/status", "utf8").split("\n").find((l) => l.startsWith("VmRSS:"))
    return line === undefined ? "?" : line.slice(6).trim()
}
let done = 0
async function waiter(i: number): Promise<void> {
    const pad = [i, 1, 2, 3, 4, 5, 6, 7]
    await new Promise<void>((resolve) => {
        if (i >= 0) resolve()
    })
    done += pad.length
}
async function main(): Promise<void> {
    for (let b = 0; b < 100; b += 1) {
        for (let i = 0; i < 1000; i += 1) void waiter(i)
        await new Promise<void>((resolve) => setTimeout(resolve, 1))
    }
    console.log("settle batches=100 done=" + done + " rssKB=" + rssKB())
}
void main()
