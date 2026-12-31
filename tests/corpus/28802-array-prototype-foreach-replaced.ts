Array.prototype.forEach = function () { console.log("replaced"); };
const a: any = JSON.parse("[1,2]");
a.forEach((v: any) => console.log(v));
