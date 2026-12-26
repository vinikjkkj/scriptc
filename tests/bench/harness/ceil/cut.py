# cut.py <zapo spec/proto/index.js> <out.js>: the generated bundle with only SessionStructure and RecordStructure among its messages
import re, sys
s = open(sys.argv[1], encoding='utf-8').read()
head = s[:s.index('j.waproto=((n={}).') + len('j.waproto=((n={}),') - 1]
def seg(name):
    a = s.index('n.%s=function(){' % name)
    end = re.compile(r'\}\(\),(?=n\.[A-Z]\w*=)|\}\(\),(?=n\),module)').search(s, a)
    return s[a:end.start() + 3]
open(sys.argv[2], 'w', encoding='utf-8').write(head + ',' + seg('SessionStructure') + ',' + seg('RecordStructure') + ',n),module.exports=j;\n')
