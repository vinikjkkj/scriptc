// The check phase runs what was queued before it, in order, however many are queued or cleared while it runs.
const seen: string[] = [];
const ids: ReturnType<typeof setImmediate>[] = [];

for (let i = 0; i < 40; i++) {
  ids.push(
    setImmediate(() => {
      seen.push("a" + i);
      // clear a later one of this phase, an earlier (fired) one, and queue a burst for the next phase
      if (i % 5 === 0) clearImmediate(ids[i + 3]);
      if (i % 7 === 0 && i > 0) clearImmediate(ids[i - 1]);
      for (let k = 0; k < 6; k++) {
        const later = setImmediate(() => {
          seen.push("b" + i + "." + k);
          if (k === 0) setImmediate(() => seen.push("c" + i));
        });
        if (k % 3 === 2) clearImmediate(later);
      }
    }),
  );
}
for (let i = 1; i < 40; i += 4) clearImmediate(ids[i]);

const last = setImmediate(() => seen.push("never"));
last.unref();
console.log(last.hasRef());
clearImmediate(last);
console.log(last.hasRef());

process.on("exit", () => {
  console.log(seen.length);
  console.log(seen.join(" "));
});
