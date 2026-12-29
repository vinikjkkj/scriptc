// planted stretches for the counting build: a 400 ms busy run made of 20 ms turns, then a 400 ms run of empty timers
function busy(n: number): void {
  const t = Date.now()
  while (Date.now() - t < 20) {}
  if (n > 1) setTimeout(() => busy(n - 1), 1)
  else setTimeout(() => quiet(), 1000)
}
function quiet(): void {
  let n = 0
  const h = setInterval(() => {
    n += 1
    if (n === 40) {
      clearInterval(h)
      setTimeout(() => console.log('done'), 1000)
    }
  }, 10)
}
setTimeout(() => busy(20), 1000)
