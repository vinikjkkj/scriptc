// lab: 100000 awaits on a promise whose resolve is dropped
let done = 0
async function waiter(i: number): Promise<void> {
    const pad = [i, 1, 2, 3, 4, 5, 6, 7]
    await new Promise<void>((resolve) => {
        if (false) resolve()
    })
    done += pad.length
}
for (let i = 0; i < 100000; i += 1) void waiter(i)
setTimeout(() => {
    console.log("drop 100000 done=" + done + " rssKB=" + Math.round(process.memoryUsage.rss() / 1024))
}, 50)
