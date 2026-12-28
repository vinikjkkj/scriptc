/* A program that wakes often and does next to nothing: the case the trim gate is for. tests/harness/heap-trim.test.ts counts the
 * [heaptrim] lines it prints with the gate on and with SCR_HEAP_TRIM_GATE=0. */
const TICKS = 30;
let n = 0;
const timer = setInterval(() => {
  n++;
  if (n === TICKS) {
    clearInterval(timer);
    console.log("ticks " + String(n));
  }
}, 100);
