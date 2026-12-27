// control: differs on purpose (argv[0] is node under Node and the binary's own path compiled)
console.log(process.argv[0]!.endsWith("node") || process.argv[0]!.endsWith("node.exe"))
