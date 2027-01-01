'use strict';
// Positive control of the census: a graph held by an armed timer lies behind it; with the timer cleared it does not.
function build() { const hub = { kids: [], tag: 'hub' }; for (let i = 0; i < 500; i++) hub.kids.push({ i: i, back: hub }); return hub; }
function churn(hub, n) { for (let k = 0; k < n; k++) { const o = { h: hub, self: null }; o.self = o; } }
function main() {
  const hub = build();
  const t = setTimeout(function () { console.log(hub.tag); }, 60000);
  churn(hub, 2000);
  console.error('CONTROL armed-done');
  clearTimeout(t);
  churn(hub, 2000);
  console.error('CONTROL cleared-done');
  console.log(hub.kids.length);
}
main();
