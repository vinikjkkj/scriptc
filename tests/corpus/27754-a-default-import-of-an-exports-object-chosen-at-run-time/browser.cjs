function make(name) {
  const log = (text) => {
    if (log.enabled) console.log(`browser ${name} ${text}`);
  };
  log.enabled = name.startsWith("on");
  return log;
}
module.exports = make;
