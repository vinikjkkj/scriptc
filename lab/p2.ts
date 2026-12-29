const child = Object.create(JSON.parse('{"c5":5}'));
child.a = 1;
console.log(child.c5, Object.keys(child).join(), JSON.stringify(child));
