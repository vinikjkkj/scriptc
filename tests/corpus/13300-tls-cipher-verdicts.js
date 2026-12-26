import tls from 'tls';
// createSecureContext's ciphers string is Node's processCiphers plus the
// OpenSSL cipher-list verdict: a list that selects nothing is Node's
// ERR_SSL_NO_CIPHER_MATCH, a valid list builds (the context is a handle, so
// only the verdict is printed here). The lists that select only suites mbedTLS
// lacks (eNULL, aNULL, SRP, Suite B, NULL-SHA, ...) are accepted by Node and
// refused here: tests/harness/tls-cipher-unavailable.test.ts holds them.
const show = (label, opts) => {
  try { tls.createSecureContext(opts); console.log(label, 'ok'); }
  catch (e) { console.log(label, e.name, e.code, e.message); }
};
const lists = [
  'AES256-SHA', 'ECDHE-RSA-AES128-GCM-SHA256', 'HIGH:!aNULL', 'DEFAULT', 'DEFAULT:!DEFAULT',
  'ALL:!ALL', '!ALL', 'NULL:!NULL', 'SSLv3', 'TLSv1.2', 'TLSv1',
  'TLSv1.3', 'kRSA', 'ECDHE+AESGCM', 'kECDHE:-ECDHE-RSA-AES128-SHA', 'MEDIUM', 'LOW',
  'RC4', '3DES', 'DES', 'IDEA', 'SEED', 'CAMELLIA256-SHA', 'PSK', 'ARIA', 'CHACHA20',
  'kPSK', 'x', 'x:y', 'AES256-SHA:x', 'a b', ' ', 'ECDHE,AESGCM', 'ECDHE;kRSA',
  'COMPLEMENTOFDEFAULT', 'DEFAULT@SECLEVEL=0', 'HIGH@STRENGTH',
  'ALL@SECLEVEL=1', 'EXP40', 'FIPS',
  'kDH', 'DH', 'EECDH', 'EDH', 'DHE-RSA-AES256-SHA256', 'ECDSA', 'aRSA', 'aECDSA',
];
for (const c of lists) show(JSON.stringify(c), { ciphers: c });
show('empty string', { ciphers: '' });
show('undefined', { ciphers: undefined });
show('null', { ciphers: null });
show('only separators', { ciphers: ':' });
show('two separators', { ciphers: '::' });
show('NUL truncates', { ciphers: 'ECDHE\u0000x' });
