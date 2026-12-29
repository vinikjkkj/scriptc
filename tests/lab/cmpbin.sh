# LAB: is the candidate's binary main's? Else which defined symbols differ (name and size).
a=$1; b=$2; label=$3
echo "BIN $label $(sha256sum "$a" | cut -c1-16) $(stat -c %s "$a") vs $(sha256sum "$b" | cut -c1-16) $(stat -c %s "$b")"
if cmp -s "$a" "$b"; then echo "BIN $label IDENTICAL"; return 0 2>/dev/null || exit 0; fi
nm --defined-only -S "$a" | awk '{print $NF" "$2}' | sort > /tmp/a.sym
nm --defined-only -S "$b" | awk '{print $NF" "$2}' | sort > /tmp/b.sym
echo "BIN $label symbols $(wc -l < /tmp/a.sym) vs $(wc -l < /tmp/b.sym) differing lines $(diff /tmp/a.sym /tmp/b.sym | grep -c '^[<>]')"
diff /tmp/a.sym /tmp/b.sym | grep '^[<>]' | head -40 | sed "s/^/BIN $label /"
for s in .text .rodata .data .bss .data.rel.ro; do echo "BIN $label $s $(size -A "$a" | awk -v s=$s '$1==s{print $2}') vs $(size -A "$b" | awk -v s=$s '$1==s{print $2}')"; done
