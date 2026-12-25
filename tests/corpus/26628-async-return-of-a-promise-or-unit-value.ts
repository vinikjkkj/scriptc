// An async function returns `null | Promise<T>` (or `undefined | Promise<T>`) where its declared payload holds both arms: the promise is adopted, the
// unit value resolves at once, in Node's order.
type Outcome = "accepted" | "refused";

class Uploader {
  private tail: Promise<unknown> = Promise.resolve();

  private run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task);
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async send(n: number): Promise<Outcome> {
    await null;
    if (n > 5) throw new Error("too big: " + n);
    return n > 1 ? "accepted" : "refused";
  }

  async settle(n: number): Promise<string> {
    let outcome: Outcome | null = "refused";
    try {
      outcome = await this.run(async () => (n > 0 ? this.send(n) : null));
    } catch (error) {
      return "caught " + (error as Error).message;
    }
    return String(outcome);
  }

  async pick(n: number): Promise<number | undefined> {
    const later: Promise<number> | undefined = n > 0 ? this.double(n) : undefined;
    return later;
  }

  private async double(n: number): Promise<number> {
    return n * 2;
  }
}

function ticks(label: string, count: number): void {
  let p = Promise.resolve();
  for (let i = 1; i <= count; i++) p = p.then(() => console.log(label, "tick", i));
}

async function main(): Promise<void> {
  const uploader = new Uploader();
  console.log(await uploader.settle(0), await uploader.settle(1), await uploader.settle(2), await uploader.settle(9));
  const some = uploader.pick(4).then((v) => console.log("some", v));
  const none = uploader.pick(0).then((v) => console.log("none", v));
  ticks("order", 6);
  await some;
  await none;
}

void main();
