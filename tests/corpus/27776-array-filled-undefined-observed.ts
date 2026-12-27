// The same initializer on arrays whose slots are asked whether they exist: every slot does.
function count(xs: (string | undefined)[]): number {
  let n = 0;
  xs.forEach(() => {
    n++;
  });
  return n;
}

function escaped(): void {
  const xs: (string | undefined)[] = new Array(100).fill(undefined);
  console.log(count(xs), xs.length);
}

function returned(): (string | undefined)[] {
  const xs: (string | undefined)[] = new Array(5).fill(undefined);
  xs[1] = "x";
  return xs;
}

function walked(): void {
  const xs: (string | undefined)[] = new Array(7).fill(undefined);
  let n = 0;
  xs.forEach((v) => {
    n += v === undefined ? 1 : 100;
  });
  console.log(n);
}

function captured(): () => number {
  const xs: (string | undefined)[] = new Array(9).fill(undefined);
  return () => count(xs);
}

function holes(): void {
  const xs: (string | undefined)[] = new Array(6);
  xs[2] = "y";
  console.log(count(xs), String(xs[0]), xs[2]);
}

escaped();
console.log(count(returned()));
walked();
console.log(captured()());
holes();
