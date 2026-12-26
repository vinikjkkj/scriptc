function setup(env) { function create(ns) { const f = function (m) { console.log(ns, m); }; f.ns = ns; return f; } create.enabled = function () { return env.x === 1; }; return create; }
module.exports = setup;
