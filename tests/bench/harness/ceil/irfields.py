# irfields.py <arm> <files...>: the type each class field got, from the --emit-ir JSON
import json, sys
for path in sys.argv[2:]:
    try: ir = json.load(open(path))
    except Exception: continue
    for c in ir.get('classes', []):
        fs = c.get('fields', [])
        if fs: print('FIELDS %s %s: %s' % (sys.argv[1], c.get('name'), ' '.join('%s:%s' % (f.get('name'), (f.get('type') or {}).get('kind')) for f in fs)))
