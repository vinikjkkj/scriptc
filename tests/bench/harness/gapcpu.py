# lab/cpurank: perf script (--show-mmap-events -F comm,pid,tid,time,period,ip,sym,dso, callchains) on stdin; argv: pmon.json, binary-or-"node", out.json.
# CPU ms (task-clock periods) of every sample, grouped the same way for the compiled program and for Node.
import sys, re, json, collections, subprocess, shutil, glob, os
pm = json.load(open(sys.argv[1])); binp = sys.argv[2]; node = binp == 'node'
hdr = re.compile(r'^(.*?)\s+(\d+)/(\d+)\s+([\d.]+):\s+(\d+)\s*(.*)$')
frm = re.compile(r'^\s*([0-9a-f]+)\s+(.*?)\s+\((.*)\)\s*$')
mm = re.compile(r'PERF_RECORD_MMAP2 (-?\d+)/(-?\d+): \[(0x[0-9a-f]+|0)\((0x[0-9a-f]+)\) @ (0x[0-9a-f]+|0)\b.*?: (\S+) (.*)$')
name = os.path.basename(binp)
t0 = pm.get('t0_ms', 0) / 1000.0
wins, op = [], None
for m in pm.get('marks', []):
    g = re.search(r'\[phase-(begin|end)\] (\S+)', m['line'])
    if not g: continue
    t = t0 + m['t_ms'] / 1000.0
    if g.group(1) == 'begin':
        if not wins: wins.append(('startup', 0.0, t))
        op = (g.group(2), t)
    elif op: wins.append((op[0], op[1], t)); op = None
def phase(t):
    for n, a, b in wins:
        if a <= t < b: return n
    return 'other'
samples, maps, cur = [], [], None
for line in sys.stdin:
    if 'PERF_RECORD_' in line:
        g = mm.search(line)
        if g and not node and 'x' in g.group(6) and g.group(7).rstrip().endswith(name):
            maps.append((int(g.group(1)), int(g.group(3), 16), int(g.group(4), 16), int(g.group(5), 16)))
        continue
    h = hdr.match(line)
    if h:
        cur = [h.group(1).strip(), int(h.group(2)), int(h.group(3)), int(h.group(5)), [], float(h.group(4))]; samples.append(cur)
        f = frm.match(h.group(6))
        if f: cur[4].append((int(f.group(1), 16), f.group(2), f.group(3)))
        continue
    f = frm.match(line)
    if f and cur is not None and len(cur[4]) < 48: cur[4].append((int(f.group(1), 16), f.group(2), f.group(3)))
lane = min(s[1] for s in samples if s[4])
def pkg(p):
    if re.search(r'spec/proto|protobufjs|/proto/index\.', p): return 'protobuf'
    if '/node_modules/mysql2/' in p: return 'mysql2'
    if '/node_modules/ioredis/' in p or '/node_modules/redis-parser/' in p: return 'ioredis'
    if 'fake-server' in p: return 'bench + fake server'
    if '@zapo-js' in p or 'zapo' in p or '/tree/' in p: return 'zapo + stores'
    if p.startswith('node:'): return 'node internals JS'
    return 'other JS'
# ---- compiled: source frames of addresses inside the binary
segs, res, tool = [], {}, None
def vaddr(ip):
    for _, start, ln, pgoff in lm:
        if start <= ip < start + ln:
            off = ip - start + pgoff
            for o, v, sz in segs:
                if o <= off < o + sz: return off - o + v
    return None
SRC = re.compile(r'^(.*\.(?:ts|tsx|mts|cts|js|mjs|cjs)):\d+(?::\d+)?$')
if not node:
    for l in subprocess.run(['readelf', '-lW', binp], capture_output=True, text=True).stdout.split('\n'):
        p = l.split()
        if p and p[0] == 'LOAD': segs.append((int(p[1], 16), int(p[2], 16), int(p[4], 16)))
    lm = [m for m in maps if m[0] == lane] or maps
    want = sorted({v for s in samples if s[1] == lane for i, (ip, _, _) in enumerate(s[4]) for v in [vaddr(ip - (1 if i else 0))] if v is not None})
    tool = shutil.which('llvm-symbolizer') or (sorted(glob.glob('/usr/lib/llvm-*/bin/llvm-symbolizer')) or [None])[-1]
    out = subprocess.run([tool, '--obj=' + binp, '--inlines'], input=''.join(f'0x{v:x}\n' for v in want), capture_output=True, text=True).stdout
    for v, block in zip(want, out.split('\n\n')):
        ls = block.strip().split('\n')
        for i in range(1, len(ls), 2):
            g = SRC.match(ls[i])
            if g: res[v] = pkg(g.group(1)); break
def owner(chain):
    for i, (ip, s, d) in enumerate(chain):
        v = vaddr(ip - (1 if i else 0))
        if v in res: return res[v]
    return 'no program frame'
def kernel(chain):
    j = ' '.join(s for _, s, _ in chain)
    if re.search(r'tcp_|sock|__sys_sendto|__sys_recvfrom|unix_stream|sendmsg|recvmsg|ip_|__dev_queue|netif|nf_|pipe_write|pipe_read|ksys_write|ksys_read|vfs_read|vfs_write|do_writev', j): return 'kernel: sockets and io'
    if re.search(r'page_fault|handle_mm_fault|madvise|zap_p|sys_brk|sys_mmap|sys_munmap|sys_mprotect|vm_munmap', j): return 'kernel: memory'
    if re.search(r'epoll|ep_poll|do_sys_poll|futex|schedule|wake_up', j): return 'kernel: poll and sched'
    return 'kernel: other'
CRYPTO = r'x4_|feMul|feSqr|feAdd|feSub|feNeg|fe25519|^fe_|^ge_|sha1|sha256|sha512|SHA|aes|AES|gcm|GCM|ghash|gmult|[Hh][Mm][Aa][Cc]|x25519|X25519|ed25519|ED25519|curve|cipher|Cipher|hkdf|_ladder|EVP_|OPENSSL|ossl_|mbedtls|crypto_|md5|MD5'
ALLOC = r'^(__libc_)?(malloc|free|calloc|realloc|cfree)$|_int_malloc|_int_free|malloc_consolidate|unlink_chunk|tcache|sysmalloc|systrim|_int_realloc|_int_memalign|operator new|operator delete|checked_request|malloc_trim|mtrim'
def comp_kind(s, d, own):
    if 'scr_lab_busy' in s: return 'PLANTED busy loop'
    if re.search(CRYPTO, s): return 'crypto'
    if re.search(r'mem(cpy|move|set)', s): return 'memcpy, buffers, containers'
    if re.search(ALLOC, s) or re.search(r'scr_cyc_alloc|scr_cyc_free|scr_cyc_ar|_release|_retain|_free_dead|_dtor|_drop$|scr_rc_|scr_cyc_on_release', s): return 'allocation and refcount'
    if re.search(r'scr_cyc_|_trace(_v)?$|_visit|scr_collect|mark_gray|scan_black|collect_white|scr_dyn_trace|scr_weak', s): return 'GC / cycle collector'
    if re.search(r'^sc_(dc|da|td|dfa|dfk)_|scr_td|scr_dyn_(new|from|box)|scr_smallint|scr_rec_view|scr_box|scr_union', s): return 'conversions (boxing, dyn<->static)'
    if re.search(r'obj_get|key_get|objinst|scr_cm_|dynSet|key_set|obj_set|obj_put|dm_hash|idx_get|bufnum|own_shadows|scr_dyn|dyn_key|scr_ord|dyn_kind|dyn_plain|proto_|scr_member', s): return 'dyn property access and dyn ops'
    if re.search(r'scr_str|strlen|strcmp|strncmp|memcmp|memchr|f64_to|utf8|utf16|lre_|scr_jb|scr_num|strchr|strnlen|strtod|scr_json', s): return 'strings and UTF-8/16'
    if re.search(r'scr_map|scr_set|scr_arr|scr_bytes|scr_buf', s): return 'memcpy, buffers, containers'
    if s.startswith('sc_'): return 'program code: ' + own
    if re.search(r'^scr_|^sc_dyn|^uv_|pthread|clock_gettime|vdso', s) or 'vdso' in d: return 'loop, promises, timers, other runtime'
    return 'unclassified'
def node_kind(s, d):
    if re.search(r'Scavenge|MarkCompact|Marking|Sweep|Evacuat|RememberedSet|Heap::|MemoryAllocator|ConcurrentMarking|WriteBarrier|MarkingVisitor|Scavenger|FreeList|Allocat.*Space', s): return 'GC / cycle collector'
    if 'libcrypto' in d or re.search(CRYPTO, s): return 'crypto'
    if re.search(r'LoadIC|StoreIC|KeyedLoad|KeyedStore|LookupIterator|GetProperty|SetProperty|StubCache|Runtime_.*Property|OrderedHash|HashTable|FindOrdered|MapPrototype|GetOwnProperty', s): return 'dyn property access and dyn ops'
    if re.search(r'mem(cpy|move|set)', s): return 'memcpy, buffers, containers'
    if re.search(ALLOC, s): return 'allocation and refcount'
    if re.search(r'String|Utf8|Unicode|RegExp|irregexp|memcmp|strlen|strcmp|NumberTo|DoubleTo|Utf16', s): return 'strings and UTF-8/16'
    if d.startswith('/tmp/perf-') or d.endswith('.map'):
        m = re.search(r'(file://\S+|node:\S+|/\S+\.(?:ts|js|mjs|cjs))', s)
        if s.startswith('Builtin:') or not m: return 'program code: V8 builtins, interpreter, stubs'
        return 'program code: ' + pkg(m.group(1))
    if 'Builtins_' in s: return 'program code: V8 builtins, interpreter, stubs'
    if re.search(r'^uv_|uv__|Microtask|Promise|TickInfo|MakeCallback|AsyncWrap|node::|clock_gettime', s) or 'vdso' in d: return 'loop, promises, timers, other runtime'
    if 'v8::' in s: return 'loop, promises, timers, other runtime'
    return 'unclassified'
kinds, owners, pids, top, threads = collections.Counter(), collections.Counter(), collections.Counter(), collections.Counter(), collections.Counter()
busy = 0.0; total = 0.0
# split of the two big groups: by the kind of thing the runtime works on, by leaf symbol, and by the emitted function that asked
THINGS = [('dyn node', r'scr_dyn|sc_dyn'), ('string', r'scr_str|intern'), ('array', r'scr_arr|sc_arr'), ('map/set', r'scr_map|scr_set'), ('typed record', r'sc_r|sc_release__|sc_rrelease|sc_retain__|sc_gc'),
          ('closure', r'closure|scr_box|sc_cr|sc_clo'), ('promise/async', r'promise|scr_prom|coro|microtask'), ('bytes', r'scr_bytes|scr_buf'), ('union', r'union'), ('bigint', r'scr_big'), ('cycle/arena', r'scr_cyc|scr_pool')]
things = collections.defaultdict(collections.Counter); askers = collections.defaultdict(collections.Counter)
def split(k, chain, ms):
    if not (k.startswith('allocation') or k.startswith('dyn property') or k.startswith('conversions') or k.startswith('GC')): return
    thing = None
    for _, s, _ in chain[:6]:
        for name_, r in THINGS:
            if re.search(r, s): thing = name_; break
        if thing and thing != 'cycle/arena': break
    things[k][thing or 'other'] += ms
    askers[k][next((clean(s) for _, s, _ in chain if s.startswith('sc_')), 'no emitted frame')] += ms
phk = collections.defaultdict(collections.Counter); syms = collections.defaultdict(collections.Counter)
callers = collections.defaultdict(collections.Counter); skind = {}
def clean(x): return re.sub(r'file://\S+/(node_modules|tree)/', r'\1/', re.sub(r'/home/runner/\S+?/(node_modules|tree)/', r'\1/', x))[:110]
for comm, pid, tid, period, chain, tm in samples:
    if not chain: continue
    ms = period / 1e6; total += ms
    ip, s, d = chain[0]
    pids['lane' if pid == lane else 'child ' + comm] += ms
    if pid != lane: kinds['child processes'] += ms; continue
    threads['main' if tid == pid else comm] += ms
    iskern = d.startswith('[kernel') or 'vmlinux' in d or d.startswith('(kernel')
    own = None if node else owner(chain)
    if iskern: k = kernel(chain)
    elif node: k = node_kind(s, d)
    else: k = comp_kind(s, d, own)
    if node and tid != pid and k != 'GC / cycle collector': k = 'other threads of the program (jit, uv pool)'
    kinds[k] += ms
    if not node and not iskern: split(k, chain, ms)
    ph = phase(tm); phk[ph][k] += ms
    key = (d.rsplit('/', 1)[-1][:18], clean(s))
    syms[key][ph] += ms; skind[key] = k
    ch = []
    for _, cs, cd in chain[1:]:
        c = clean(cs)
        if c != key[1] and (not ch or ch[-1] != c): ch.append(c)
        if len(ch) == 5: break
    callers[key][' < '.join(ch)] += ms
    if 'scr_lab_busy' in s: busy += ms
    if not node: owners[own + ' | ' + ('kernel' if iskern else k.split(':')[0])] += ms
    top[(d.rsplit('/', 1)[-1][:18], re.sub(r'file://\S+/(node_modules|tree)/', r'\1/', s)[:90])] += ms
json.dump({'things': things, 'askers': {k: v.most_common(40) for k, v in askers.items()}, 'total': total, 'kinds': kinds, 'owners': owners, 'pids': pids, 'threads': threads, 'busy_ms': busy, 'tool': tool, 'resolved': len(res),
           'phk': phk, 'syms': [[d, s, skind[(d, s)], round(sum(c.values())), {p: round(v) for p, v in c.items()}, [[ch, round(v)] for ch, v in callers[(d, s)].most_common(4)]]
                                for (d, s), c in sorted(syms.items(), key=lambda kv: -sum(kv[1].values()))[:int(os.environ.get('GAP_SYMS', '90'))]],
           'top': [[d, s, round(v)] for (d, s), v in top.most_common(45)]}, open(sys.argv[3], 'w'))
