/* readtrace (LAB, ram10): filter of `valgrind --tool=lackey --trace-mem=yes` output: which bytes of one image were loaded.
 *   readtrace <bias-hex> <size> <phase-flag-file> <pid-file> <binary-basename> <out>
 * out: one byte per image byte; bit 0 = loaded at any time, bit 1 = loaded after the phase flag file appeared (the traffic phase). */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
int main(int argc, char **argv) {
  unsigned long bias = strtoul(argv[1], 0, 16), size = strtoul(argv[2], 0, 10);
  unsigned char *seen = calloc(size, 1);
  static char line[256], ibuf[1 << 20];
  setvbuf(stdin, ibuf, _IOFBF, sizeof ibuf);
  unsigned long n = 0, loads = 0, inimg = 0;
  int phase = 0, mapped = 0;
  struct stat st;
  while (fgets(line, sizeof line, stdin)) {
    if ((++n & ((1 << 20) - 1)) == 0 || n == 20000) {
      if (!phase && stat(argv[3], &st) == 0) { phase = 1; fprintf(stderr, "PHASE at line %lu\n", n); }
      if (!mapped) {
        char path[64], pid[32] = "", m[1024];
        FILE *p = fopen(argv[4], "r");
        if (p && fgets(pid, sizeof pid, p)) {
          snprintf(path, sizeof path, "/proc/%d/maps", atoi(pid));
          FILE *f = fopen(path, "r");
          while (f && fgets(m, sizeof m, f)) {
            unsigned long lo, hi, off; char perm[8];
            size_t len = strlen(m), bl = strlen(argv[5]);
            if (len > bl + 1 && !strncmp(m + len - 1 - bl, argv[5], bl) && sscanf(m, "%lx-%lx %7s %lx", &lo, &hi, perm, &off) == 4 && off == 0) { fprintf(stderr, "MAPBASE %lx expected %lx\n", lo, bias); mapped = 1; break; }
          }
          if (f) fclose(f);
        }
        if (p) fclose(p);
      }
    }
    if (line[0] != ' ' || (line[1] != 'L' && line[1] != 'M')) continue;
    loads++;
    char *e;
    unsigned long a = strtoul(line + 3, &e, 16);
    if (*e != ',' || a < bias || a - bias >= size) continue;
    unsigned long len = strtoul(e + 1, 0, 10), o = a - bias;
    inimg++;
    for (unsigned long i = 0; i < len && o + i < size; i++) seen[o + i] |= phase ? 3 : 1;
  }
  FILE *out = fopen(argv[6], "wb");
  fwrite(seen, 1, size, out);
  fclose(out);
  fprintf(stderr, "TRACE lines=%lu loads=%lu in-image=%lu phase=%d\n", n, loads, inimg, phase);
  return 0;
}
