# rewrite.py <file.c>... (LAB, agentreq): put LAB_SITE(t) before the release of every temporary of the shape
#   t = property read; [pending test]; x = conversion(t); [pending test]; release(t)     with no other statement in between
import re, sys
RD = re.compile(r'^\s*ScrDyn \*(sc_t\d+) = (?:sc_dyn_key_get_lit|sc_dyn_key_get|scr_dyn_obj_get|scr_dyn_obj_key_get)\(')
PEND = re.compile(r'^if \(__builtin_expect\(scr_exc_pending\(\), 0\)\) \{$')
LAB = re.compile(r'^sc_[a-z0-9_]+:;?$')
total = 0
for f in sys.argv[1:]:
    L = open(f, encoding='utf-8', errors='surrogateescape').read().split('\n')
    if any('LAB_SITE(' in x for x in L): continue
    at = []
    for i, l in enumerate(L):
        m = RD.match(l)
        if not m: continue
        t = m.group(1)
        conv = re.compile(r'^(?:[A-Za-z_]\w*[ \*]+)?sc_[tl]\w* = (?:sc_dc_|sc_da_|scr_dyn_to_)\w*\(%s\b' % t)
        rel = 'scr_dyn_release(%s);' % t
        use = re.compile(r'\b%s\b' % t)
        j, seen = i + 1, 0
        while j < len(L) and j < i + 80:
            s = re.sub(r'/\*.*?\*/', '', L[j]).strip()
            if PEND.match(s):
                d = 1; j += 1
                while d and j < len(L): d += L[j].count('{') - L[j].count('}'); j += 1
                continue
            if not s or LAB.match(s): j += 1; continue
            if not seen and conv.match(s): seen = 1; j += 1; continue
            if seen:
                if s == rel: at.append((j, t)); break
                if use.search(s) or '{' in s or '}' in s or s.startswith(('goto ', 'return ')): break
                j += 1; continue
            break
    for j, t in reversed(at): L.insert(j, '  LAB_SITE(%s);' % t)
    total += len(at)
    if at: open(f, 'w', encoding='utf-8', errors='surrogateescape', newline='\n').write('\n'.join(L))
    print('rewrite.py: %d sites in %s' % (len(at), f.split('/')[-1]))
print('rewrite.py: total %d' % total)
