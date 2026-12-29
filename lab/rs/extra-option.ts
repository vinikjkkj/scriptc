class Cache {
  readonly max: number;
  constructor(options: { max?: number } = {}) { this.max = options.max ?? 10; }
}
// @ts-expect-error a key the type does not declare
const c = new Cache({ ttlMs: 1000 });
console.log(c.max);
