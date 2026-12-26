// Preloaded into the compiler by build.sh: the Node process's own peak resident set, at exit.
process.on("exit", () => {
  process.stdout.write(`compiler: peak RSS ${process.resourceUsage().maxRSS} kB\n`);
});
