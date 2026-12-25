// `const { signal } = controller` and `const { aborted } = signal`: the handle's members bound by a pattern, the binding outliving the field.
class Pool {
  private retry = new AbortController();
  async pending(): Promise<void> {
    const { signal } = this.retry;
    console.log("before", signal.aborted);
    await null;
    const { aborted, reason } = signal;
    console.log("after", signal.aborted, aborted, String(reason));
    console.log(signal === this.retry.signal);
  }
  replace(): void {
    this.retry.abort("replaced");
    this.retry = new AbortController();
  }
}

const pool = new Pool();
void pool.pending();
pool.replace();
const controller = new AbortController();
const { signal: renamed } = controller;
controller.abort("done");
const { aborted: isAborted, reason: why } = renamed;
console.log(isAborted, String(why));
