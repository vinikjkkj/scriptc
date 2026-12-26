# wirediff.py <node.jsonl> <bin.jsonl>: the two arms, label by label and field by field. A field that is random by nature
# is compared by presence and type only; each one is listed below with its reason.
import json, re, sys

MASK = {
    "mediaKey": "fresh random key per upload",
    "fileEncSha256": "hash of the ciphertext under the random media key",
    "thumbnailEncSha256": "same, thumbnail",
    "directPath": "the fake server's upload path",
    "url": "the fake server's upload URL (random port and path)",
    "thumbnailDirectPath": "upload path",
    "staticUrl": "upload URL",
    "handle": "upload handle of the fake server",
    "sidecar": "MACs under the random media key",
    "streamingSidecar": "MACs under the random media key",
    "firstScanSidecar": "MACs under the random media key",
    "messageSecret": "fresh random secret per message",
    "mediaKeyTimestamp": "wall clock",
    "mediaKeyTimestampMs": "wall clock",
    "messageTimestamp": "wall clock",
    "timestampSeconds": "wall clock",
    "timestampMs": "wall clock",
    "senderTimestampMs": "wall clock",
    "senderTimestamp": "wall clock",
    "recipientTimestamp": "wall clock",
    "stickerSentTs": "wall clock",
    "lastUpdatedMs": "wall clock",
    "updated_at_ms": "wall clock",
    "created_at_ms": "wall clock",
    "expires_at_ms": "wall clock",
    "ephemeralSettingTimestamp": "wall clock",
    "t": "wall clock",
    "phash": "hash over the random device identities",
    "senderKeyHash": "from the random identity keys",
    "recipientKeyHash": "from the random identity keys",
    "deviceListMetadata": None,
    "ciphertext": "encrypted under random ratchet keys",
    "expiresAtMs": "wall clock",
    "updatedAtMs": "wall clock",
    "plaintextHash": None,
}
MASK = {k: v for k, v in MASK.items() if v}
# the database: key material and ciphertext are random; message_bytes is decoded and compared as a message
DB_KEY_TABLES = ("auth", "session", "identity", "sender_key", "prekey", "pre_key", "signed", "signal", "appstate", "app_state", "secret", "token", "retry")

def shape(v):
    if isinstance(v, str) and v.startswith("<bytes "):
        return f"<bytes len {(len(v) - 8) // 2}>"
    return f"<{type(v).__name__}>"

def diff(a, b, path, key, keytable, out):
    if key in MASK or (keytable and isinstance(a, str) and a.startswith("<bytes ")):
        if shape(a).split()[0] != shape(b).split()[0]:
            out.append((path, shape(a), shape(b)))
        return
    if key == "content" and "rawNode" in path and isinstance(a, str) and a.startswith("<bytes "):
        return
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if k not in b:
                out.append((f"{path}.{k}", json.dumps(a[k])[:120], "ABSENT"))
            elif k not in a:
                out.append((f"{path}.{k}", "ABSENT", json.dumps(b[k])[:120]))
            else:
                diff(a[k], b[k], f"{path}.{k}", k, keytable, out)
        if list(a) != list(b) and set(a) == set(b):
            out.append((f"{path} (key order)", ",".join(a)[:160], ",".join(b)[:160]))
        return
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append((f"{path}.length", len(a), len(b)))
        for i, (x, y) in enumerate(zip(a, b)):
            diff(x, y, f"{path}[{i}]", key, keytable, out)
        return
    if a != b or type(a) is not type(b):
        out.append((path, json.dumps(a)[:160], json.dumps(b)[:160]))

def load(name):
    groups = {}
    for line in open(name, encoding="utf-8"):
        # the link page and the media server listen on a random port per run
        label, value = json.loads(re.sub(r"3EB0[0-9A-F]{6,}", "3EB0X", re.sub(r"127\.0\.0\.1:\d+", "127.0.0.1:P", line)))
        groups.setdefault(label, []).append(value)
    return groups

node, ours = load(sys.argv[1]), load(sys.argv[2])
total, seen = 0, {}
for label in list(node) + [l for l in ours if l not in node]:
    a, b = node.get(label, []), ours.get(label, [])
    keytable = label.startswith("db ") and any(t in label for t in DB_KEY_TABLES)
    if len(a) != len(b):
        print(f"DIFF {label}: {len(a)} lines on node, {len(b)} on the binary")
        total += 1
    for i, (x, y) in enumerate(zip(a, b)):
        out = []
        diff(x, y, "", "", keytable, out)
        for path, va, vb in out:
            total += 1
            family = (label.split(" ")[0], label.split(" ")[1] if label.startswith(("app", "db")) else "", path)
            seen[family] = seen.get(family, 0) + 1
            if seen[family] <= 3:
                print(f"DIFF {label}[{i}] {path}: node={va} ours={vb}")
print("labels node", len(node), "binary", len(ours), "differences", total)
for family, n in sorted(seen.items()):
    if n > 3:
        print(f"  {n} of {family}")
for label in node:
    if label.startswith(("app result", "peer", "app sink-has", "wire status", "app failed", "app end")) or label.endswith("count"):
        print("NODE", label, json.dumps(node[label])[:200])
        print("OURS", label, json.dumps(ours.get(label))[:200])
sys.exit(1 if total else 0)
