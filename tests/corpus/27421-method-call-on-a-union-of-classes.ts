// A method each class of a union declares, called through the union.
class A {
  n = 2;
  size(): number { return this.n; }
  mask(x?: number): string { return "a" + (x ?? 1); }
}
class B {
  n = 5;
  size(): number { return this.n * 2; }
  mask(x?: number): string { return "b" + (x ?? 2); }
}
class C extends B {
  size(): number { return 100; }
}
function f(x: A | B): string {
  return x.size() + x.mask() + x.mask(7);
}
console.log(f(new A()), f(new B()), f(new C()));
