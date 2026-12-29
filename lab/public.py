"""public.py <zapo source tree> <installed zapo-js dir> <app dir>
Copies the src test files whose imports of zapo code are all served by a public subpath of the package into <app>/src, the imports
rewritten to those subpaths. Only how a module is found changes; test helpers under __tests__ travel along. A value name counts only
when the public subpath exports the SAME declaration the test imported (followed through the dist .d.ts re-exports)."""
import json, os, re, sys

tree, pkg, app = (os.path.abspath(a).replace("\\", "/") for a in sys.argv[1:4])
dist = pkg + "/dist"
paths = json.load(open(tree + "/tsconfig.json"))["compilerOptions"]["paths"]
subs = {("zapo-js" + k[1:]): pkg + "/" + v["types"][2:] for k, v in json.load(open(pkg + "/package.json"))["exports"].items() if isinstance(v, dict)}
norm = lambda p: os.path.normpath(p).replace("\\", "/")

def dts(base):
    return next((c for c in (base + ".d.ts", base + "/index.d.ts", base) if c.endswith(".d.ts") and os.path.isfile(c)), None)

cache = {}
def exports(f):
    """exported name -> file that declares it"""
    if f in cache:
        return cache[f]
    out = cache[f] = {}
    s = open(f, encoding="utf-8").read()
    rel = lambda spec: dts(norm(os.path.join(os.path.dirname(f), spec))) if spec.startswith(".") else None
    imported = {}
    for names, spec in re.findall(r"import (?:type )?\{([^}]*)\} from ['\"]([^'\"]+)['\"]", s):
        for n in filter(None, (x.strip().removeprefix("type ") for x in names.split(","))):
            a, _, b = n.partition(" as ")
            imported[b or a] = (rel(spec), a)
    for n in re.findall(r"export (?:declare )?(?:abstract )?(?:class|function|const|let|interface|type|enum|namespace) ([A-Za-z_$][\w$]*)", s):
        out[n] = f
    for names, spec in re.findall(r"export (?:type )?\{([^}]*)\}(?: from ['\"]([^'\"]+)['\"])?", s):
        for n in filter(None, (x.strip().removeprefix("type ") for x in names.split(","))):
            a, _, b = n.partition(" as ")
            src, name = (rel(spec), a) if spec else imported.get(a, (None, a))
            out[b or a] = exports(src).get(name, src) if src else f
    for spec in re.findall(r"export \* from ['\"]([^'\"]+)['\"]", s):
        t = rel(spec)
        if t:
            out.update(exports(t))
    return out

public = {}
for sub, f in subs.items():
    for n, decl in exports(f).items():
        public.setdefault((n, decl), sub)

def source_of(f, spec):
    """the source file or directory an import names, None for node: and third-party packages"""
    if spec.startswith("."):
        return norm(os.path.join(os.path.dirname(f), spec))
    for k, (to,) in paths.items():
        if "*" in k and spec.startswith(k[:-1]):
            return tree + "/" + to.replace("*", spec[len(k) - 1:])
        if spec == k:
            return tree + "/" + to
    return None

STMT = re.compile(r"^(import|export)\s+(type\s+)?([^'\"]*?)\s*(?:\bfrom\s+)?['\"]([^'\"\n]+)['\"];?", re.M)

def rewrite(f, done, private_types):
    """-> None, or why the file cannot use the public surface"""
    if f in done:
        return done[f][1]
    done[f] = (None, None)
    s = open(f, encoding="utf-8").read()
    why = []
    def sub(m):
        word, typ, clause, spec = m.groups()
        p = source_of(f, spec)
        if p is None or spec == "zapo-js" or spec.startswith("zapo-js/"):
            return m[0]
        if "/__tests__/" in p or p.endswith("/__tests__"):
            helper = next((c for c in (p + ".ts", p + "/index.ts") if os.path.isfile(c)), None)
            if helper is None:
                why.append("helper not found " + spec)
                return m[0]
            r = rewrite(helper, done, private_types)
            if r:
                why.append(r)
            back = os.path.relpath(helper[:-3], os.path.dirname(f)).replace("\\", "/")
            return m[0].replace(spec, back if back.startswith(".") else "./" + back)
        d = dts(dist + p[len(tree + "/src"):])
        if word != "import" or not clause.startswith("{") or d is None:
            why.append(f"{word} {clause[:20]!r} of {p[len(tree) + 1:]}")
            return m[0]
        groups = {}
        have = exports(d)
        for n in filter(None, (x.strip() for x in clause.strip("{} \n").split(","))):
            only_type = bool(typ) or n.startswith("type ")
            n = n.removeprefix("type ")
            name = n.split(" as ")[0]
            sp = public.get((name, have.get(name)))
            if sp is None and not only_type:
                why.append("private value " + name)
                continue
            if sp is None:
                private_types.add(name)
                back = os.path.relpath(d[:-5], os.path.dirname(app + f[len(tree):])).replace("\\", "/")
                sp = back if back.startswith(".") else "./" + back
            groups.setdefault((sp, only_type), []).append(n)
        return "\n".join(f"import {'type ' if t else ''}{{ {', '.join(ns)} }} from '{sp}'" for (sp, t), ns in groups.items())
    out = STMT.sub(sub, s)
    if re.search(r"\bimport\(\s*['\"](?:@|\.\./)", out):
        why.append("dynamic import of zapo code")
    done[f] = (out, why[0] if why else None)
    return done[f][1]

taken, refused, ptypes = [], {}, set()
written = {}
for d, _, fs in os.walk(tree + "/src"):
    for name in sorted(fs):
        if not name.endswith(".test.ts") or name.endswith(".flow.test.ts"):
            continue
        f = norm(os.path.join(d, name))
        done = {}
        why = rewrite(f, done, ptypes)
        bad = why or next((w for _, w in done.values() if w), None)
        if bad:
            refused[f[len(tree) + 1:]] = bad
            continue
        taken.append(f[len(tree) + 1:])
        written.update({k: v[0] for k, v in done.items()})
for f, text in written.items():
    to = app + f[len(tree):]
    os.makedirs(os.path.dirname(to), exist_ok=True)
    open(to, "w", encoding="utf-8", newline="\n").write(text)
print(f"public: {len(taken)} test files taken, {len(refused)} refused, {len(ptypes)} private type names imported from dist declarations")
json.dump({"taken": taken, "refused": refused}, open(app + "/public.json", "w"), indent=1)
