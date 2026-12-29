// control: one stderr line that only the compiled program writes (argv[0] is node under Node and the binary's own path compiled)
const onNode = process.argv[0]!.endsWith("node") || process.argv[0]!.endsWith("node.exe")
if (!onNode) console.error("one side only")
console.log("done")
