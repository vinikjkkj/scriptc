/* control of constmap: three pages of a 64-page constant table are read */
#include <stdio.h>
#include <unistd.h>
__attribute__((section(".rodata"))) const volatile char __attribute__((aligned(4096))) planted_table[64 * 4096] = {1};
int main(void) {
  int s = 0;
  s += planted_table[3 * 4096 + 8]; s += planted_table[20 * 4096 + 8]; s += planted_table[50 * 4096 + 8];
  printf("%d\n", s);
  fflush(stdout);
  sleep(4);
  return 0;
}
