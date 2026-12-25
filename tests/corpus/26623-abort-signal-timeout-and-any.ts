// The static AbortSignal.timeout(ms) and AbortSignal.any(signals): TimeoutError from an unref'd timer, the first abort's reason.
function show(label: string, s: AbortSignal): void {
  const reason = s.reason as { name?: string; message?: string; code?: number } | string | undefined;
  console.log(label, s.aborted, typeof reason === "object" ? reason.name + " " + reason.message + " " + String(reason.code) : String(reason));
}
async function main(): Promise<void> {
  const controller = new AbortController();
  const other = new AbortController();
  const timeout = AbortSignal.timeout(20);
  const both = AbortSignal.any([timeout, controller.signal]);
  const byHand = AbortSignal.any([other.signal, controller.signal]);
  const never = AbortSignal.any([]);
  both.addEventListener("abort", () => console.log("both fired"));
  byHand.addEventListener("abort", () => console.log("byHand fired"));
  show("start", both);
  controller.abort("stop");
  show("both", both);
  show("byHand", byHand);
  show("timeout", timeout);
  other.abort("late");
  show("byHand again", byHand);
  const born = AbortSignal.any([timeout, other.signal, controller.signal]);
  show("born", born);
  console.log(born.reason === other.signal.reason);
  await new Promise<void>((r) => setTimeout(r, 40));
  show("timeout", timeout);
  const later = AbortSignal.any([AbortSignal.timeout(5)]);
  later.addEventListener("abort", () => show("later", later));
  await new Promise<void>((r) => setTimeout(r, 30));
  show("never", never);
  try {
    AbortSignal.timeout(-1);
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
  const unref = AbortSignal.timeout(60000);
  console.log("pending", unref.aborted);
}
void main();
