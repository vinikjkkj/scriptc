type Name = "c0" | "c1" | "c2" | "c10" | "c11";
interface Cell { v: number }
const bag = {} as Record<Name, Cell>;
bag.c0 = { v: 0 }; bag.c2 = { v: 2 }; bag.c10 = { v: 10 }; bag.c1 = { v: 1 }; bag.c11 = { v: 11 };
console.log(Object.keys(bag).join(","));
