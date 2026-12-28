import { readFileSync } from "node:fs"
// lab: 100000 awaits on a promise whose resolve is called
function rssKB(): string {
    const line = readFileSync("/proc/self/status", "utf8").split("\n").find((l) => l.startsWith("VmRSS:"))
    return line === undefined ? "?" : line.slice(6).trim()
}
let done = 0
async function waiter(i: number): Promise<void> {
    const pad = [i, 1, 2, 3, 4, 5, 6, 7]
    await new Promise<void>((resolve) => {
        if (true) resolve()
    })
    done += pad.length
}
for (let i = 0; i < 100000; i += 1) void waiter(i)
setTimeout(() => {
    console.log("settle 100000 done=" + done + " rssKB=" + rssKB())
}, 50)
