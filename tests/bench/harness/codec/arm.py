# arm.py <h|e|clean> <root>...: lab arms of the session record codec. Swaps zapo's four calls in every src/signal/session/encoding.ts under the roots
# for the arm's codec (lab-codec.ts beside it); clean restores. The compiled input of the lab only.
import sys, os, glob, shutil
arm, roots = sys.argv[1], sys.argv[2:]
here = os.path.dirname(os.path.abspath(__file__))
files = []
for r in roots:
    files += glob.glob(os.path.join(os.path.expanduser(r), 'src', 'signal', 'session', 'encoding.ts'))
if not files: sys.exit('arm.py: no encoding.ts under ' + ' '.join(roots))
# arm e builds its messages with factories in the generated module itself: a dynamic `new` written in TypeScript changes what the whole program is checked for
FACTORIES = [('Rec', 'RecordStructure'), ('Session', 'SessionStructure'), ('Chain', 'SessionStructure.Chain'), ('ChainKey', 'SessionStructure.Chain.ChainKey'),
             ('MessageKey', 'SessionStructure.Chain.MessageKey'), ('PendingPreKey', 'SessionStructure.PendingPreKey'), ('PendingKeyExchange', 'SessionStructure.PendingKeyExchange')]
for r in roots:
    g = os.path.join(os.path.expanduser(r), 'spec', 'proto', 'index.js')
    if not os.path.exists(g): continue
    if not os.path.exists(g + '.orig'): shutil.copy(g, g + '.orig')
    shutil.copy(g + '.orig', g)
    if arm not in ('e', 'd'): continue
    with open(g, 'a', encoding='utf-8', newline='\n') as out:
        text = open(g + '.orig', encoding='utf-8').read()
        if 'P=_.Reader' not in text: sys.exit('arm.py: no reader binding in ' + g)
        out.write('\n;j.waproto.RecordStructure.labReader=_.Reader;j.waproto.RecordStructure.labBufferReader=_.BufferReader;')
        out.write('\n;' + ''.join('j.waproto.RecordStructure.labNew_%s=function(){return new j.waproto.%s};' % x for x in FACTORIES) + '\n')
    print('arm.py: e factories in %s' % g)
for f in files:
    if not os.path.exists(f + '.orig'): shutil.copy(f, f + '.orig')
    shutil.copy(f + '.orig', f)
    lab = os.path.join(os.path.dirname(f), 'lab-codec.ts')
    if os.path.exists(lab): os.remove(lab)
    if arm == 'clean': continue
    s = open(f, encoding='utf-8').read()
    if arm in ('e', 'd'):  # the arm installs itself on the generated holder: one import, no call site changes
        for head in ('export function encodeSignalSessionRecord(record: SignalSessionRecord): Uint8Array {\n',
                     'export function decodeSignalSessionRecord(raw: unknown): SignalSessionRecord {\n'):
            if s.count(head) != 1: sys.exit('arm.py: %s: no single %r' % (f, head))
            s = s.replace(head, head + '    labInstall()\n')
        open(f, 'w', encoding='utf-8', newline='\n').write("import { labInstall } from './lab-codec'\n" + s)
        shutil.copy(os.path.join(here, 'lab-codec-%s.ts' % arm), lab)
        print('arm.py: e installed beside %s' % f)
        continue
    enc = dec = 0
    head = 'proto.RecordStructure.encode('
    while head in s:
        i = s.index(head)
        j = s.index('}).finish()', i)
        s = s[:i] + 'labEncode(' + s[i + len(head):j] + '})' + s[j + len('}).finish()'):]
        enc += 1
    old = 'proto.RecordStructure.decode('
    dec = s.count(old)
    s = s.replace(old, 'labDecode(')
    if (enc, dec) != (3, 1): sys.exit('arm.py: %s: replaced %d encodes and %d decodes, wanted 3 and 1' % (f, enc, dec))
    s = "import { labDecode, labEncode } from './lab-codec'\n" + s
    open(f, 'w', encoding='utf-8', newline='\n').write(s)
    shutil.copy(os.path.join(here, 'lab-codec-%s.ts' % arm), lab)
    print('arm.py: %s patched %s (3 encode, 1 decode)' % (arm, f))
