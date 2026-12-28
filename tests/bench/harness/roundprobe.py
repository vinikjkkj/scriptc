import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
a = 'const before = grantSig();'
b = 'if (grantSig() === before)'
if s.count(a) != 1 or s.count(b) != 1:
    sys.exit('roundprobe: sites %d %d' % (s.count(a), s.count(b)))
snap = 'const __snap = () => ({ vs: [...viewShapeKeys], st: [...structViewTargetKeys], sd: [...structViewDeniedKeys], cv: [...classViewNeeded], cf: [...CLASS_FED_INTERFACES].map(([k, v]) => k + "=" + v), ev: erasedViewsSignature().split("\\n") }); const __s0 = __snap();'
diff = '{ const __s1 = __snap(); const __o = []; for (const k of Object.keys(__s1)) { const x = new Set(__s0[k]), y = new Set(__s1[k]); const add = __s1[k].filter((e) => !x.has(e)), del = __s0[k].filter((e) => !y.has(e)); if (add.length || del.length) __o.push(k + " +" + add.length + " -" + del.length + (del.length ? " removed=" + JSON.stringify(del.slice(0, 12).map((e) => e.slice(0, 250))) : "") + (add.length && add.length < 8 ? " added=" + JSON.stringify(add.map((e) => e.slice(0, 250))) : "")); } console.error("DISCOVERY-ROUND round=" + round + " noted=" + erasedViewsNoted() + " " + (__o.join(" ; ") || "same")); }\n'
s = s.replace(a, a + ' ' + snap)
s = s.replace(b, diff + b)
open(p, 'w', encoding='utf-8').write(s)
