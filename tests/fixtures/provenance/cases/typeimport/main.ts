// Names a type and a value in one import from packages whose declarations sit
// apart from their JavaScript, one per spelling of `types`. The declarations
// say `port: number`; make() and visit() deliver a string, so every crossing
// into `Info` must throw.
import { good, make, visit, Info } from "typesfile";
import { good as goodBare, Info as Bare } from "typesbare";
import { good as goodDir, Info as Dir } from "typesdir";

const show = (i: Info): void => console.log(i.port + 1);
const loud = (run: () => void): void => {
  try {
    run();
    console.log("quiet");
  } catch (e) {
    console.log((e as Error).message);
  }
};

const a: Info = good();
const b: Bare = goodBare();
const c: Dir = goodDir();
show(a);
show(b);
show(c);
loud(() => {
  const i: Info = make();
  show(i);
});
loud(() => show(make()));
loud(() => show(make() as Info));
loud(() => visit((i: Info) => show(i)));
