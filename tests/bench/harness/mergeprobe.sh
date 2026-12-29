#!/bin/bash
# mergeprobe.sh (LAB, ram10): does a named section for long texts survive the string merge of GNU ld and ld.lld, where does it land, what does it cost in bytes
set -u
d=$(mktemp -d); cd "$d" || exit 1
for i in 1 2; do
  { echo "#include <stdio.h>"
    echo "#ifdef NAMED"; echo "__attribute__((section(NAMED))) static const char long_$i[] = \"LONGTEXT$i $(head -c 3000 /dev/zero | tr '\0' x) shared\";"; echo "#define L long_$i"
    echo "#else"; echo "#define L \"LONGTEXT$i $(head -c 3000 /dev/zero | tr '\0' x) shared\""; echo "#endif"
    echo "void f$i(void) { puts(\"short-a-$i\"); puts(L); puts(\"short-b-$i\"); puts(\"shared\"); }"
    [ $i = 1 ] && echo "void f2(void); int main(void) { f1(); f2(); return 0; }"; } > t$i.c
done
for cc in gcc clang; do
  command -v $cc > /dev/null || continue
  for ld in bfd lld; do
    for named in none '".rodata.sc_longtext"' '"sc_longtext"'; do
      def=(); [ "$named" != none ] && def=("-DNAMED=$named")
      $cc -O2 -fdata-sections -ffunction-sections -fuse-ld=$ld "${def[@]}" t1.c t2.c -o p 2> err || { echo "MERGE $cc $ld $named: failed $(head -c 200 err)"; continue; }
      order=$(strings -n 6 -t d p | grep -E 'LONGTEXT|short-' | sort -n | awk '{print substr($2,1,9)}' | tr '\n' ' ')
      secs=$(readelf -SW p | grep -oE '(\.rodata[^ ]*|sc_longtext) +PROGBITS +[0-9a-f]+ [0-9a-f]+ [0-9a-f]+ [0-9a-f]+ +[A-Z]+' | awk '{printf "%s:size=0x%s:flags=%s ", $1, $5, $NF}')
      strip -s p -o q
      echo "MERGE $cc $ld named=$named stripped-bytes=$(stat -c %s q) order: $order| sections: $secs| $(./p | md5sum | cut -c1-8)"
    done
  done
done
