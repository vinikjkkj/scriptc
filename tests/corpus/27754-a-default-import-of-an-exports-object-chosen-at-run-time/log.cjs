if (typeof process === "undefined" || process.type === "renderer") {
  module.exports = require("./browser.cjs");
} else {
  module.exports = require("./node.cjs");
}
