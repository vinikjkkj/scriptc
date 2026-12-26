class W {
  /**
   * @param {(String|URL)} address
   * @param {Object} [options]
   */
  constructor(address, options) {
    this.url = '-';
    if (address !== null) {
      if (address instanceof URL) this.url = address.href;
      else this.url = new URL(address).href;
    }
  }
}
const make = { W: W, other: 1 };
const K = make['W'];
console.log(new K(null).url, new K('http://a/b').url);
console.log(new W('http://c/d').url, new W(new URL('http://e/f')).url);
