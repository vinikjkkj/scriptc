/* readtrace (LAB, ram10): filter of `valgrind --tool=lackey --trace-mem=yes` output: which bytes of one image were loaded.
 *   readtrace <bias-hex> <size> <phase-flag-file> <pid-file> <binary-basename> <out>
 * out: the DISTINCT loads inside the image as packed records {uint32 offset, uint16 length, uint8 bits}; bit 0 = made at any time, bit 1 = made
 * between the phase flag file and the flag file with ".end" appended (the traffic phase). */
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#define SLOTS (1u << 23)
static uint64_t keys[SLOTS];
static unsigned char bitsOf[SLOTS];
int main(int argc, char **argv) {
  unsigned long bias = strtoul(argv[1], 0, 16), size = strtoul(argv[2], 0, 10);
  unsigned long distinct = 0;
  static char line[256], ibuf[1 << 20];
  setvbuf(stdin, ibuf, _IOFBF, sizeof ibuf);
  unsigned long n = 0, loads = 0, inimg = 0;
  int phase = 0, mapped = 0;
  char endflag[4096];
  snprintf(endflag, sizeof endflag, "%s.end", argv[3]);
  struct stat st;
  while (fgets(line, sizeof line, stdin)) {
    if ((++n & ((1 << 20) - 1)) == 0 || n == 20000) {
      if (!phase && stat(argv[3], &st) == 0) { phase = 1; fprintf(stderr, "PHASE at line %lu\n", n); }
      if (phase == 1 && stat(endflag, &st) == 0) { phase = 2; fprintf(stderr, "PHASE-END at line %lu\n", n); }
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
    uint64_t k = ((uint64_t)o << 16) | (len & 0xffff);
    uint32_t h = (uint32_t)((k * 0x9E3779B97F4A7C15ull) >> 41);
    while (keys[h] && keys[h] != k + 1) h = (h + 1) & (SLOTS - 1);
    if (!keys[h]) { keys[h] = k + 1; if (++distinct > SLOTS / 2) { fprintf(stderr, "TABLE FULL\n"); return 1; } }
    bitsOf[h] |= phase == 1 ? 3 : 1;
  }
  FILE *out = fopen(argv[6], "wb");
  for (uint32_t i = 0; i < SLOTS; i++)
    if (keys[i]) {
      uint64_t k = keys[i] - 1;
      uint32_t o = (uint32_t)(k >> 16);
      uint16_t len = (uint16_t)k;
      fwrite(&o, 4, 1, out); fwrite(&len, 2, 1, out); fwrite(&bitsOf[i], 1, 1, out);
    }
  fclose(out);
  fprintf(stderr, "TRACE lines=%lu loads=%lu in-image=%lu distinct=%lu phase=%d\n", n, loads, inimg, distinct, phase);
  return 0;
}
