function setup(env) {
  function make(name) {
    const log = (text) => {
      if (log.enabled) console.log(`${make.prefix} ${name} ${text}`);
    };
    log.enabled = name.startsWith("on");
    return log;
  }
  Object.keys(env).forEach((key) => {
    make[key] = env[key];
  });
  return make;
}
module.exports = setup;
