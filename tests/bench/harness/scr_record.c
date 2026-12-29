/* scr_record.c (LAB): run a program as a ptraced child and record the first entry into each of its functions, in windows and epochs, writing
 * the log `scriptc layout-order` reads (the format of runtime/src/scr_layout_prof.c). Linux x86-64. The program is not changed on disk.
 *
 *   scr_record <log> <pidfile> <window-ms> <program> [args...]
 *
 * SIGUSR1 to the RECORDER starts a new epoch. SIGTERM, SIGINT and SIGHUP are passed on to the program. */
#define _GNU_SOURCE
#include <elf.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ptrace.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/user.h>
#include <sys/wait.h>
#include <unistd.h>

typedef struct {
  uint64_t off; /* symbol value: image-relative in a PIE, absolute otherwise */
  uint8_t orig, armed, seen;
  uint32_t epoch, first, windows, mark;
} Fn;

static Fn *fns;
static size_t nfns;
static uint64_t base;
static int memfd = -1;
static uint32_t epoch, window = 1, seq;
static unsigned long traps, rearms;
/* the program gives idle text pages back (madvise), and a written page then reads as the file again: every arm writes every entry */
static int old_arm; /* SCR_RECORD_OLD=1: the arm that only rewrites what trapped, the control of that */
static volatile sig_atomic_t got_usr1, got_alarm, got_term;

static void die(const char *what) {
  fprintf(stderr, "scr_record: %s: %s\n", what, strerror(errno));
  exit(111);
}

static int by_off(const void *a, const void *b) {
  uint64_t x = ((const Fn *)a)->off, y = ((const Fn *)b)->off;
  return x < y ? -1 : x > y;
}

static void read_at(int fd, void *buf, size_t n, off_t at) {
  if (pread(fd, buf, n, at) != (ssize_t)n) die("reading the program");
}

/* every defined function symbol of .symtab, once per address */
static void load_symbols(const char *path, Elf64_Ehdr *eh) {
  int fd = open(path, O_RDONLY);
  if (fd < 0) die(path);
  read_at(fd, eh, sizeof *eh, 0);
  Elf64_Shdr *sh = malloc((size_t)eh->e_shnum * sizeof *sh);
  read_at(fd, sh, (size_t)eh->e_shnum * sizeof *sh, (off_t)eh->e_shoff);
  for (int i = 0; i < eh->e_shnum; i++) {
    if (sh[i].sh_type != SHT_SYMTAB) continue;
    size_t n = sh[i].sh_size / sizeof(Elf64_Sym);
    Elf64_Sym *syms = malloc(sh[i].sh_size);
    read_at(fd, syms, sh[i].sh_size, (off_t)sh[i].sh_offset);
    fns = calloc(n, sizeof *fns);
    for (size_t k = 0; k < n; k++) {
      Elf64_Sym *s = &syms[k];
      if (ELF64_ST_TYPE(s->st_info) != STT_FUNC || s->st_size == 0 || s->st_shndx == SHN_UNDEF || s->st_shndx >= eh->e_shnum) continue;
      if (!(sh[s->st_shndx].sh_flags & SHF_EXECINSTR)) continue;
      fns[nfns++].off = s->st_value;
    }
    free(syms);
  }
  close(fd);
  free(sh);
  if (nfns == 0) { fprintf(stderr, "scr_record: %s has no function symbols\n", path); exit(111); }
  qsort(fns, nfns, sizeof *fns, by_off);
  size_t u = 1;
  for (size_t k = 1; k < nfns; k++)
    if (fns[k].off != fns[u - 1].off) fns[u++] = fns[k];
  nfns = u;
}

static uint64_t auxv_entry(pid_t pid) {
  char p[64];
  snprintf(p, sizeof p, "/proc/%d/auxv", (int)pid);
  int fd = open(p, O_RDONLY);
  if (fd < 0) die("auxv");
  Elf64_auxv_t a;
  while (read(fd, &a, sizeof a) == (ssize_t)sizeof a)
    if (a.a_type == AT_ENTRY) { close(fd); return a.a_un.a_val; }
  die("AT_ENTRY");
  return 0;
}

static int open_mem(pid_t pid) {
  char p[64];
  snprintf(p, sizeof p, "/proc/%d/mem", (int)pid);
  return open(p, O_RDWR);
}

static void poke(int fd, uint64_t off, uint8_t byte) {
  if (pwrite(fd, &byte, 1, (off_t)(base + off)) != 1) die("writing a breakpoint");
}

static void arm_all(void) {
  const uint8_t int3 = 0xCC;
  for (size_t k = 0; k < nfns; k++)
    if (!old_arm || !fns[k].armed) { poke(memfd, fns[k].off, int3); fns[k].armed = 1; }
}

/* a fork child has its own copy of the armed text: give it the program back */
static void disarm_child(pid_t pid) {
  int fd = open_mem(pid);
  if (fd < 0) return;
  for (size_t k = 0; k < nfns; k++)
    if (fns[k].armed) poke(fd, fns[k].off, fns[k].orig);
  close(fd);
}

static Fn *lookup(uint64_t off) {
  Fn key;
  key.off = off;
  return bsearch(&key, fns, nfns, sizeof *fns, by_off);
}

static void hit(Fn *f) {
  traps++;
  if (!f->seen || f->epoch != epoch) { f->seen = 1; f->epoch = epoch; f->first = seq++; }
  if (f->mark != window) { f->mark = window; f->windows++; }
}

static void on_sig(int s) {
  if (s == SIGUSR1) got_usr1 = 1;
  else if (s == SIGALRM) got_alarm = 1;
  else got_term = s;
}

static pid_t tgid_of(pid_t tid) {
  char p[64], line[256];
  snprintf(p, sizeof p, "/proc/%d/status", (int)tid);
  FILE *f = fopen(p, "r");
  int tg = 0;
  if (f == NULL) return 0;
  while (fgets(line, sizeof line, f) != NULL)
    if (sscanf(line, "Tgid: %d", &tg) == 1) break;
  fclose(f);
  return tg;
}

static void write_log(const char *path) {
  FILE *f = fopen(path, "w");
  if (f == NULL) die(path);
  size_t ran = 0;
  for (size_t k = 0; k < nfns; k++) ran += fns[k].seen;
  fprintf(f, "# scr-layout-profile 2 base=%llx guards=%zu epochs=%u windows=%u listens=0 accepts=0\n", (unsigned long long)base, nfns, epoch + 1u, window);
  for (size_t k = 0; k < nfns; k++)
    if (fns[k].seen) fprintf(f, "%llx %u %u %u\n", (unsigned long long)fns[k].off, fns[k].epoch, fns[k].first, fns[k].windows);
  fclose(f);
  fprintf(stderr, "scr_record: %zu of %zu functions ran, %lu stops, %lu re-arms, %u epochs\n", ran, nfns, traps, rearms, epoch + 1u);
}

int main(int argc, char **argv) {
  if (argc < 5) { fprintf(stderr, "usage: scr_record <log> <pidfile> <window-ms> <program> [args...]\n"); return 2; }
  const char *log = argv[1], *pidfile = argv[2], *prog = argv[4];
  long window_ms = strtol(argv[3], NULL, 10);
  old_arm = getenv("SCR_RECORD_OLD") != NULL;
  Elf64_Ehdr eh;
  load_symbols(prog, &eh);

  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = on_sig; /* no SA_RESTART: a signal ends the wait below */
  sigaction(SIGUSR1, &sa, NULL);
  sigaction(SIGALRM, &sa, NULL);
  sigaction(SIGTERM, &sa, NULL);
  sigaction(SIGINT, &sa, NULL);
  sigaction(SIGHUP, &sa, NULL);

  FILE *pf = fopen(pidfile, "w");
  if (pf != NULL) { fprintf(pf, "%d\n", (int)getpid()); fclose(pf); }

  pid_t child = fork();
  if (child < 0) die("fork");
  if (child == 0) {
    if (ptrace(PTRACE_TRACEME, 0, NULL, NULL) != 0) die("ptrace is not allowed here");
    if (!old_arm) setenv("SCR_TEXT_DROP", "0", 1); /* the training run keeps its pages; the shipped program is not touched */
    execv(prog, argv + 4);
    die(prog);
  }
  int st;
  if (waitpid(child, &st, 0) != child || !WIFSTOPPED(st)) die("the program did not start");
  if (ptrace(PTRACE_SETOPTIONS, child, NULL,
             (void *)(long)(PTRACE_O_TRACECLONE | PTRACE_O_TRACEFORK | PTRACE_O_TRACEVFORK | PTRACE_O_TRACEEXEC | PTRACE_O_EXITKILL)) != 0)
    die("PTRACE_SETOPTIONS");
  base = auxv_entry(child) - eh.e_entry;
  memfd = open_mem(child);
  if (memfd < 0) die("/proc/pid/mem");
  for (size_t k = 0; k < nfns; k++)
    if (pread(memfd, &fns[k].orig, 1, (off_t)(base + fns[k].off)) != 1) die("reading the text");
  arm_all();
  if (window_ms > 0) {
    struct itimerval it;
    it.it_interval.tv_sec = window_ms / 1000;
    it.it_interval.tv_usec = (window_ms % 1000) * 1000;
    it.it_value = it.it_interval;
    setitimer(ITIMER_REAL, &it, NULL);
  }
  ptrace(PTRACE_CONT, child, NULL, NULL);

  int recording = 1, status = 0;
  for (;;) {
    if (got_term) { kill(child, got_term); got_term = 0; }
    if (got_usr1) { got_usr1 = 0; epoch++; window++; if (recording) { arm_all(); rearms++; } }
    if (got_alarm) { got_alarm = 0; window++; if (recording) { arm_all(); rearms++; } }
    pid_t t = waitpid(-1, &st, __WALL);
    if (t < 0) {
      if (errno == EINTR) continue;
      break;
    }
    if (WIFEXITED(st) || WIFSIGNALED(st)) {
      if (t == child) { status = st; break; }
      continue;
    }
    if (!WIFSTOPPED(st)) continue;
    int sig = WSTOPSIG(st), ev = st >> 16, deliver = sig;
    if (ev == PTRACE_EVENT_CLONE || ev == PTRACE_EVENT_VFORK) deliver = 0;
    else if (ev == PTRACE_EVENT_FORK) deliver = 0;
    else if (ev == PTRACE_EVENT_EXEC) {
      if (t != child) { ptrace(PTRACE_DETACH, t, NULL, NULL); continue; } /* another program now */
      recording = 0;                                                      /* the program replaced itself: its text is gone */
      deliver = 0;
    } else if (sig == SIGSTOP) {
      /* the first stop of a new thread or child. A fork child (its own thread group, not sharing our text) is given the program back and let go */
      if (tgid_of(t) != child) {
        char a[64];
        uint8_t byte = 0;
        snprintf(a, sizeof a, "/proc/%d/mem", (int)t);
        int fd = open(a, O_RDWR);
        /* vfork and posix_spawn children share the text: a byte written through one is read through the other */
        int shared = 0;
        if (fd >= 0 && recording) {
          Fn *f = &fns[0];
          if (f->armed) {
            uint8_t probe = 0x90;
            poke(fd, f->off, probe);
            if (pread(memfd, &byte, 1, (off_t)(base + f->off)) == 1 && byte == probe) shared = 1;
            poke(fd, f->off, 0xCC);
          }
        }
        if (fd >= 0) close(fd);
        if (!shared) {
          if (recording) disarm_child(t);
          ptrace(PTRACE_DETACH, t, NULL, NULL);
          continue;
        }
      }
      deliver = 0;
    } else if (sig == SIGTRAP) {
      struct user_regs_struct r;
      siginfo_t si;
      if (recording && ptrace(PTRACE_GETREGS, t, NULL, &r) == 0 && ptrace(PTRACE_GETSIGINFO, t, NULL, &si) == 0 && si.si_code > 0) {
        Fn *f = lookup(r.rip - 1 - base);
        if (f != NULL) {
          if (f->armed) { hit(f); poke(memfd, f->off, f->orig); f->armed = 0; }
          r.rip -= 1;
          ptrace(PTRACE_SETREGS, t, NULL, &r);
          deliver = 0;
        }
      }
    }
    ptrace(PTRACE_CONT, t, NULL, (void *)(long)deliver);
  }
  write_log(log);
  if (WIFSIGNALED(status)) {
    signal(WTERMSIG(status), SIG_DFL);
    raise(WTERMSIG(status));
    return 128 + WTERMSIG(status);
  }
  return WEXITSTATUS(status);
}
