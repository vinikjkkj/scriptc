# lab/mysqlgap: perf script (-F pid,tid,time,ip,sym,dso, with callchains) on stdin; argv: pmon.json of the same run, out.tsv. Buckets the samples of the LANE process by phase and kind.
import sys, re, json, collections
pm = json.load(open(sys.argv[1]))
t0 = pm['t0_ms'] / 1000.0
wins, op = [], None
for m in pm['marks']:
    g = re.search(r'\[phase-(begin|end)\] (\S+)', m['line'])
    if not g: continue
    t = t0 + m['t_ms'] / 1000.0
    if g.group(1) == 'begin':
        if not wins: wins.append(('startup', 0.0, t))
        op = (g.group(2), t)
    elif op: wins.append((op[0], op[1], t)); op = None
hdr = re.compile(r'^\s*(\d+)/(\d+)\s+([\d.]+):\s*(.*)$')
frm = re.compile(r'^\s*([0-9a-f]+)\s+(.*?)\s+\((.*)\)\s*$')
def kernel(chain):
    j = ' '.join(s for s, d in chain)
    if re.search(r'exc_page_fault|do_user_addr_fault|handle_mm_fault', j): return 'k:page-fault'
    if re.search(r'madvise|zap_pte|zap_page|__x64_sys_brk|sys_mmap|sys_munmap|sys_mprotect|vm_munmap', j): return 'k:mm-syscall(madvise/brk/mmap)'
    if re.search(r'proc_|seq_read|show_map|smaps|pid_maps|do_sys_openat', j): return 'k:procfs/open'
    if re.search(r'tcp_|sock_|__sys_sendto|__x64_sys_sendto|__sys_recvfrom|__x64_sys_recvfrom|unix_stream|pipe_write|pipe_read|ksys_write|ksys_read|do_writev', j): return 'k:socket/pipe io'
    if re.search(r'epoll|ep_poll|do_sys_poll|futex|schedule', j): return 'k:poll/sched'
    return 'k:other'
def node_user(s, d):
    if re.search(r'Scavenge|MarkCompact|Marking|Sweep|Evacuat|RememberedSet|Heap::|MemoryAllocator|ConcurrentMarking|IterateAndScavenge|WriteBarrier', s): return 'gc'
    if re.search(r'LoadIC|StoreIC|KeyedLoad|KeyedStore|LookupIterator|GetProperty|SetProperty|StubCache|Runtime_.*Property|OrderedHash|HashTable|FindOrdered|MapPrototype', s): return 'dyn/property'
    if re.search(r'sha1|sha256|sha512|SHA|aes|AES|gcm|GCM|ghash|ossl_|x25519|ed25519|fe_|ge_|curve|HMAC|EVP_|OPENSSL', s): return 'crypto'
    if re.search(r'^(__)?(memcpy|memmove|memset)', s): return 'memcpy/memset'
    if re.search(r'^(__libc_)?(malloc|free|calloc|realloc)$|_int_malloc|_int_free|malloc_consolidate|unlink_chunk|operator new', s): return 'allocator'
    if re.search(r'String|Utf8|Unicode|RegExp|irregexp|memcmp|strlen|strcmp|NumberTo|DoubleTo', s): return 'strings'
    if d.startswith('/tmp/perf-') or d.endswith('.map'):
        if s.startswith('Builtin:'):
            return 'builtins(interp/stubs)'
        return 'js code'
    if re.search(r'^uv_|uv__|Microtask|Promise|TickInfo|MakeCallback|AsyncWrap', s): return 'loop/promise'
    if 'Builtins_' in s: return 'builtins(interp/stubs)'
    if re.search(r'v8::', s): return 'v8 runtime c++'
    return 'other user'
def comp_user(s, d):
    if re.search(r'^(__)?(memcpy|memmove|memset)', s): return 'memcpy/memset'
    if re.search(r'^(__libc_)?(malloc|free|calloc|realloc|cfree)$|_int_malloc|_int_free|malloc_consolidate|unlink_chunk|malloc_trim|mtrim|sysmalloc|systrim|_int_realloc|tcache', s): return 'allocator'
    if 'libc' in d and s == '[unknown]': return 'libc unresolved'
    if re.search(r'scr_cyc_|_trace(_v)?$|_visit|scr_collect|mark_gray|scan_black|collect_white|scr_weak', s): return 'collector'
    if re.search(r'_release|_retain|scr_rc_|_free_dead|_dtor|_drop$', s): return 'refcount/release'
    if re.search(r'x4_|fe_|fe25519|feMul|feSqr|feAdd|feSub|sha1|sha256|sha512|aes|gcm|ghash|hmac|x25519|ed25519|curve|cipher|hkdf', s): return 'crypto'
    if re.search(r'scr_dyn|scr_cm_|objinst|sc_td_|sc_dc_|sc_dfk|sc_dfa|dynSet|scr_box', s): return 'dyn/property'
    if re.search(r'scr_str|scr_jb|strlen|strcmp|strncmp|memcmp|memchr|f64_to|utf8|lre_|scr_regex|scr_num', s): return 'strings'
    if re.search(r'scr_loop|scr_net|scr_promise|scr_async|scr_timer|scr_fiber|scr_next_tick|scr_immediate|scr_text_|scr_heap_trim|microtask|scr_ws', s): return 'loop/promise'
    if re.search(r'scr_map|scr_set|scr_arr', s): return 'containers(map/set/array)'
    if re.search(r'scr_bytes|scr_buf', s): return 'buffers'
    if re.search(r'^sc_', s): return 'compiled user code'
    if s.startswith('scr_'): return 'runtime other'
    return 'other user'
samples = []  # (pid, tid, t, chain)
cur = None
for line in sys.stdin:
    h = hdr.match(line)
    if h:
        cur = [int(h.group(1)), int(h.group(2)), float(h.group(3)), []]; samples.append(cur)
        rest = h.group(4)
        f = frm.match(rest) if rest else None
        if f: cur[3].append((f.group(2), f.group(3)))
        continue
    f = frm.match(line)
    if f and cur is not None and len(cur[3]) < 64: cur[3].append((f.group(2), f.group(3)))
cnt = collections.Counter(s[0] for s in samples if s[3])
lane = min(cnt) if cnt else 0
is_node = any('node' == d.rsplit('/', 1)[-1] for s in samples[:20000] if s[0] == lane for _, d in s[3][:1])
print(f'samples total={len(samples)} lane_pid={lane} lane_samples={cnt.get(lane,0)} (1 sample = 0.5 ms) node={is_node} other_pids={dict(cnt.most_common(4))}')
own, incl, via = collections.defaultdict(collections.Counter), collections.defaultdict(collections.Counter), collections.defaultdict(collections.Counter)
tab, syms, thr = collections.defaultdict(collections.Counter), collections.defaultdict(collections.Counter), collections.Counter()
for pid, tid, t, chain in samples:
    if pid != lane or not chain: continue
    ph = 'other'
    for n, a, b in wins:
        if a <= t < b: ph = n; break
    s, d = chain[0]
    thr['main' if tid == pid else 'other threads'] += 1
    if tid != pid: k = 'other threads (gc/jit/uv)'
    elif d.startswith('[kernel') or d.startswith('(kernel') or 'vmlinux' in d: k = kernel(chain)
    else: k = node_user(s, d) if is_node else comp_user(s, d)
    tab[ph][k] += 1
    if not is_node and tid == pid:
        # needs a frame-pointer build: the nearest emitted function above the leaf owns the sample; every distinct emitted function on the chain includes it
        em = [x for x, _ in chain if x.startswith('sc_')]
        own[ph][(em[0] if em else '(no emitted frame)')[:90], k] += 1
        for x in set(em): incl[ph][x[:90]] += 1
        if re.search(r'scr_str_alloc|strcmp|_int_malloc|scr_cyc_alloc|scr_dyn_obj_get$|scr_dyn_obj_get_big|scr_dyn_obj_key_get|scr_cm_probe|scr_str_intern_forget|scr_dyn_release$', s):
            via[ph][(s[:40], ' < '.join(x[:60] for x, _ in chain[1:4]))] += 1
    syms[ph][(d.rsplit('/', 1)[-1][:22], s[:90])] += 1
names = ['startup', 'send_1to1', 'recv_1to1', 'send_group', 'recv_group', 'other']
keys = collections.Counter()
for p in names: keys.update(tab[p])
print(f'threads: {dict(thr)}')
print('bucket (ms) | ' + ' | '.join(names) + ' | total')
for k, total in keys.most_common():
    print(k + ' | ' + ' | '.join(str(round(tab[p][k] / 2)) for p in names) + f' | {round(total/2)}')
print('TOTAL | ' + ' | '.join(str(round(sum(tab[p].values()) / 2)) for p in names) + f' | {round(sum(keys.values())/2)}')
with open(sys.argv[2], 'w') as o:
    for p in names:
        for (d, s), c in syms[p].most_common():
            o.write(f'{p}\t{d}\t{s}\t{c}\n')
for p in ['send_group', 'send_1to1']:
    print(f'-- top leaves {p} (ms | dso | symbol)')
    for (d, s), c in syms[p].most_common(70):
        print(f'   {c/2:.0f} | {d} | {s}')
for p in ['send_group', 'send_1to1']:
    by = collections.Counter(); 
    for (f, k), c in own[p].items(): by[f] += c
    print(f'-- {p}: owner = nearest emitted function (ms | function | its three largest buckets)')
    for f, c in by.most_common(60):
        top = sorted(((v, k) for (g, k), v in own[p].items() if g == f), reverse=True)[:3]
        print(f'   {c/2:.0f} | {f} | ' + ', '.join(f'{k} {v/2:.0f}' for v, k in top))
    print(f'-- {p}: inclusive by emitted function (ms | function)')
    for f, c in incl[p].most_common(60): print(f'   {c/2:.0f} | {f}')
    print(f'-- {p}: callers of the hot leaves (ms | leaf | chain)')
    for (l, ch), c in via[p].most_common(70): print(f'   {c/2:.0f} | {l} | {ch}')
