const net = require("node:net");
const s = net.createServer();
s.listen(0, () => { console.log("first"); s.close(() => { s.listen(0, () => { console.log("second"); s.close(); }); }); });
