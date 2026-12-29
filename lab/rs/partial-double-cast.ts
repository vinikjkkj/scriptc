interface Store { ttl(): number; put(key: string): void }
const stub = { ttl: () => 60 } as unknown as Store;
console.log(stub.ttl());
