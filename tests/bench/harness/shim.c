/* shim.c (LAB, agentreq): the counting binary leaves through _Exit, which skips its destructor: call the printer first. LAB_ADDR = its address. */
#define _GNU_SOURCE
#include <link.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/syscall.h>
#include <unistd.h>
static int first(struct dl_phdr_info *i, size_t n, void *d) { (void)n; *(uintptr_t *)d = i->dlpi_addr; return 1; }
static _Noreturn void leave(int code) {
  const char *a = getenv("LAB_ADDR");
  if (a) { uintptr_t base = 0; dl_iterate_phdr(first, &base); ((void (*)(void))(base + strtoull(a, 0, 16)))(); }
  syscall(SYS_exit_group, code);
  __builtin_unreachable();
}
void _Exit(int code) { leave(code); }
void _exit(int code) { leave(code); }
