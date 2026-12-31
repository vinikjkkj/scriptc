function has(o: any) { return "a" in o; }
try { console.log(has(JSON.parse("5"))); } catch (e) { console.log("caught"); }
