/* scr_record.c: the recorder of `scriptc build --pgo-run`. It runs the PLAIN program as its own ptraced child and records the first entry
 * into each function, in half-second windows and in epochs, into the log `scriptc layout-order` reads (the format of src/scr_layout_prof.c).
 * Linux x86-64. Nothing is added to the program and nothing on disk changes: the breakpoints live in the private pages of this one process.
 * It is never linked into a program.
 *
 *   SCR_RECORD_TARGET=<program> SCR_LAYOUT_PROFILE_OUT=<log> [SCR_LAYOUT_PROFILE_PID=<file>] scr_record [args...]
 *   scr_record --probe          exit 0 when this machine lets it trace a child, else the reason on stderr
 *
 * SIGUSR1 to the RECORDER starts a new epoch; SIGHUP, SIGINT, SIGQUIT, SIGTERM and SIGUSR2 sent to it are passed on. Its exit status is the
 * program's. <log>.status says "attached" once it traces, "failed: <why>" when the recorder itself gave up (the CLI then uses the
 * instrumented build). Threads are recorded; a forked child gets its code back and is let go; a vfork child is traced until it execs.
 * A signal can interrupt any ptrace, wait or memory call (the half-second timer among them): every one goes through RETRY.
 * SCR_RECORD_PLANT=ptrace|midway forces the two failures, for the tests of that fallback; =eintr interrupts every third such call. */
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

#define FAILED 111
#define WINDOW_MS 500
#define MAX_EXTRA 3
#define MAX_TIDS 4096

typedef struct {
  uint64_t off; /* symbol value: image-relative in a PIE, absolute otherwise */
  uint8_t orig, armed, seen;
  uint32_t epoch, first, windows, mark;
} Fn;

/* libc's listen and accept, for a dynamically linked program: what tells a server nobody connected to */
typedef struct {
  uint64_t addr;
  uint8_t orig, armed;
  int is_accept;
} Extra;

static Fn *fns;
static size_t nfns;
static Extra extras[MAX_EXTRA];
static int nextras;
static uint64_t base;
static int memfd = -1;
static uint32_t epoch, window = 1, seq;
static unsigned long listens, accepts, traps;
static const char *status_path;
static volatile sig_atomic_t got_usr1, got_alarm, got_forward;

static int plant_eintr;
static int interrupted(void) {
  static unsigned n;
  return plant_eintr && ++n % 3 == 0;
}
/* the call again for as long as it was only interrupted; its value is the call's */
#define RETRY(call)                                                  \
  __extension__({                                                    \
    long r_;                                                         \
    do {                                                             \
      if (interrupted()) { r_ = -1; errno = EINTR; }                 \
      else r_ = (long)(call);                                        \
    } while (r_ == -1 && errno == EINTR);                            \
    r_;                                                              \
  })

static void note(const char *line) {
  if (status_path == NULL) return;
  FILE *f = fopen(status_path, "w");
  if (f != NULL) { fprintf(f, "%s\n", line); fclose(f); }
}

static void die(const char *what) {
  char line[512];
  snprintf(line, sizeof line, "failed: %s: %s", what, strerror(errno));
  note(line);
  fprintf(stderr, "scr_record: %s\n", line);
  exit(FAILED);
}

static int by_off(const void *a, const void *b) {
  uint64_t x = ((const Fn *)a)->off, y = ((const Fn *)b)->off;
  return x < y ? -1 : x > y;
}

static void read_at(int fd, void *buf, size_t n, off_t at) {
  if (RETRY(pread(fd, buf, n, at)) != (long)n) die("reading an ELF file");
}

static int net_name(const char *n) { return strcmp(n, "listen") == 0 ? 0 : strcmp(n, "accept") == 0 || strcmp(n, "accept4") == 0 ? 1 : -1; }

/* every defined function of .symtab, once per address. A static program carries listen/accept there too: *statics gets their addresses */
static void load_symbols(const char *path, Elf64_Ehdr *eh, uint64_t statics[2][2], int *dynamic) {
  int fd = (int)RETRY(open(path, O_RDONLY));
  if (fd < 0) die(path);
  read_at(fd, eh, sizeof *eh, 0);
  if (memcmp(eh->e_ident, ELFMAG, SELFMAG) != 0 || eh->e_ident[EI_CLASS] != ELFCLASS64 || eh->e_machine != EM_X86_64) {
    errno = ENOEXEC;
    die("not an x86-64 ELF program");
  }
  *dynamic = 0;
  for (int i = 0; i < eh->e_phnum; i++) {
    Elf64_Phdr ph;
    read_at(fd, &ph, sizeof ph, (off_t)(eh->e_phoff + (size_t)i * sizeof ph));
    if (ph.p_type == PT_INTERP) *dynamic = 1;
  }
  Elf64_Shdr *sh = malloc((size_t)eh->e_shnum * sizeof *sh);
  if (sh == NULL) die("memory");
  read_at(fd, sh, (size_t)eh->e_shnum * sizeof *sh, (off_t)eh->e_shoff);
  for (int i = 0; i < eh->e_shnum; i++) {
    if (sh[i].sh_type != SHT_SYMTAB) continue;
    size_t n = sh[i].sh_size / sizeof(Elf64_Sym);
    Elf64_Sym *syms = malloc(sh[i].sh_size);
    Elf64_Shdr *str = &sh[sh[i].sh_link];
    char *names = malloc(str->sh_size + 1);
    fns = calloc(n + 1, sizeof *fns);
    if (syms == NULL || names == NULL || fns == NULL) die("memory");
    read_at(fd, syms, sh[i].sh_size, (off_t)sh[i].sh_offset);
    read_at(fd, names, str->sh_size, (off_t)str->sh_offset);
    names[str->sh_size] = 0;
    for (size_t k = 0; k < n; k++) {
      Elf64_Sym *s = &syms[k];
      if (ELF64_ST_TYPE(s->st_info) != STT_FUNC || s->st_size == 0 || s->st_shndx == SHN_UNDEF || s->st_shndx >= eh->e_shnum) continue;
      if (!(sh[s->st_shndx].sh_flags & SHF_EXECINSTR)) continue;
      fns[nfns++].off = s->st_value;
      int kind = s->st_name < str->sh_size ? net_name(names + s->st_name) : -1;
      if (kind >= 0 && !*dynamic) statics[kind][statics[kind][0] != 0] = s->st_value;
    }
    free(syms);
    free(names);
  }
  close(fd);
  free(sh);
  if (nfns == 0) { errno = ENOENT; die("the program has no symbol table"); }
  qsort(fns, nfns, sizeof *fns, by_off);
  size_t u = 1;
  for (size_t k = 1; k < nfns; k++)
    if (fns[k].off != fns[u - 1].off) fns[u++] = fns[k];
  nfns = u;
}

static void add_extra(uint64_t addr, int is_accept) {
  for (int i = 0; i < nextras; i++)
    if (extras[i].addr == addr) return;
  if (nextras == MAX_EXTRA) return;
  extras[nextras].addr = addr;
  extras[nextras].is_accept = is_accept;
  if (RETRY(pread(memfd, &extras[nextras].orig, 1, (off_t)addr)) != 1) return;
  nextras++;
}

/* the C library the loader mapped: its listen/accept from .dynsym. A library it cannot read leaves the counts at zero */
static void load_libc(pid_t pid) {
  char p[64], line[4096], libc[3072] = "";
  unsigned long start = 0, offset = 0;
  snprintf(p, sizeof p, "/proc/%d/maps", (int)pid);
  FILE *f = fopen(p, "r");
  if (f == NULL) return;
  while (fgets(line, sizeof line, f) != NULL) {
    char path[3072] = "";
    unsigned long a, off;
    if (sscanf(line, "%lx-%*x %*s %lx %*s %*s %3071s", &a, &off, path) != 3) continue;
    const char *name = strrchr(path, '/');
    if (name != NULL && off == 0 && (strncmp(name, "/libc.so", 8) == 0 || strncmp(name, "/libc-", 6) == 0 || strncmp(name, "/ld-musl", 8) == 0)) {
      start = a;
      offset = off;
      memcpy(libc, path, sizeof libc);
      break;
    }
  }
  fclose(f);
  if (start == 0) return;
  int fd = (int)RETRY(open(libc, O_RDONLY));
  if (fd < 0) return;
  Elf64_Ehdr eh;
  if (RETRY(pread(fd, &eh, sizeof eh, 0)) != (long)sizeof eh) { close(fd); return; }
  Elf64_Shdr *sh = malloc((size_t)eh.e_shnum * sizeof *sh);
  if (sh != NULL && RETRY(pread(fd, sh, (size_t)eh.e_shnum * sizeof *sh, (off_t)eh.e_shoff)) == (long)((size_t)eh.e_shnum * sizeof *sh)) {
    for (int i = 0; i < eh.e_shnum; i++) {
      if (sh[i].sh_type != SHT_DYNSYM) continue;
      Elf64_Sym *syms = malloc(sh[i].sh_size);
      Elf64_Shdr *str = &sh[sh[i].sh_link];
      char *names = malloc(str->sh_size + 1);
      if (syms != NULL && names != NULL && RETRY(pread(fd, syms, sh[i].sh_size, (off_t)sh[i].sh_offset)) == (long)sh[i].sh_size &&
          RETRY(pread(fd, names, str->sh_size, (off_t)str->sh_offset)) == (long)str->sh_size) {
        names[str->sh_size] = 0;
        for (size_t k = 0; k < sh[i].sh_size / sizeof(Elf64_Sym); k++) {
          Elf64_Sym *s = &syms[k];
          if (s->st_shndx == SHN_UNDEF || s->st_name >= str->sh_size || ELF64_ST_TYPE(s->st_info) != STT_FUNC) continue;
          int kind = net_name(names + s->st_name);
          if (kind >= 0) add_extra(start - offset + s->st_value, kind);
        }
      }
      free(syms);
      free(names);
    }
  }
  free(sh);
  close(fd);
}

static uint64_t auxv_entry(pid_t pid) {
  char p[64];
  snprintf(p, sizeof p, "/proc/%d/auxv", (int)pid);
  int fd = (int)RETRY(open(p, O_RDONLY));
  if (fd < 0) die("auxv");
  Elf64_auxv_t a;
  while (RETRY(read(fd, &a, sizeof a)) == (long)sizeof a)
    if (a.a_type == AT_ENTRY) { close(fd); return a.a_un.a_val; }
  die("AT_ENTRY");
  return 0;
}

static int open_mem(pid_t pid) {
  char p[64];
  snprintf(p, sizeof p, "/proc/%d/mem", (int)pid);
  return (int)RETRY(open(p, O_RDWR));
}

static void poke(int fd, uint64_t addr, uint8_t byte) {
  if (RETRY(pwrite(fd, &byte, 1, (off_t)addr)) != 1) die("writing a breakpoint");
}

/* every entry is written again, not only those that trapped: a program that gives idle text pages back (madvise) reads them as the file again */
static void arm_all(void) {
  for (size_t k = 0; k < nfns; k++) { poke(memfd, base + fns[k].off, 0xCC); fns[k].armed = 1; }
  for (int i = 0; i < nextras; i++) { poke(memfd, extras[i].addr, 0xCC); extras[i].armed = 1; }
}

/* a fork child has its own copy of the armed text: give it the program back */
static void disarm_child(pid_t pid) {
  int fd = open_mem(pid);
  if (fd < 0) die("a forked child's memory");
  for (size_t k = 0; k < nfns; k++)
    if (fns[k].armed) poke(fd, base + fns[k].off, fns[k].orig);
  for (int i = 0; i < nextras; i++)
    if (extras[i].armed) poke(fd, extras[i].addr, extras[i].orig);
  close(fd);
}

static void on_sig(int s, siginfo_t *si, void *ctx) {
  (void)ctx;
  if (s == SIGUSR1) got_usr1 = 1;
  else if (s == SIGALRM) got_alarm = 1;
  else if (si->si_code <= 0) got_forward = s; /* sent with kill(): a terminal's signal reaches the program by itself */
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

/* does another process read and write OUR program's memory (vfork, posix_spawn)? The entry point never runs again, so it can carry the question */
static int shares_memory(pid_t t, uint64_t entry) {
  int fd = open_mem(t);
  if (fd < 0) return 0;
  uint8_t was = 0, seen = 0;
  int shared = 0;
  if (RETRY(pread(memfd, &was, 1, (off_t)entry)) == 1) {
    uint8_t probe = (uint8_t)(was ^ 0x5A);
    poke(fd, entry, probe);
    shared = RETRY(pread(memfd, &seen, 1, (off_t)entry)) == 1 && seen == probe;
    poke(fd, entry, was);
  }
  close(fd);
  return shared;
}

static void write_log(const char *path) {
  FILE *f = fopen(path, "w");
  if (f == NULL) die("writing the log");
  size_t ran = 0;
  for (size_t k = 0; k < nfns; k++) ran += fns[k].seen;
  fprintf(f, "# scr-layout-profile 2 base=%llx guards=%zu epochs=%u windows=%u listens=%lu accepts=%lu\n", (unsigned long long)base, nfns, epoch + 1u, window, listens, accepts);
  for (size_t k = 0; k < nfns; k++)
    if (fns[k].seen) fprintf(f, "%llx %u %u %u\n", (unsigned long long)fns[k].off, fns[k].epoch, fns[k].first, fns[k].windows);
  if (fclose(f) != 0) die("writing the log");
  fprintf(stderr, "scr_record: %zu of %zu functions ran (%lu stops, %u epoch%s)\n", ran, nfns, traps, epoch + 1u, epoch == 0 ? "" : "s");
}

/* can this machine trace a child and write its memory? */
static int probe(void) {
  static volatile char cell = 'a';
  pid_t c = fork();
  if (c < 0) { perror("fork"); return 1; }
  if (c == 0) {
    if (getenv("SCR_RECORD_PLANT") != NULL && strcmp(getenv("SCR_RECORD_PLANT"), "ptrace") == 0) { fputs("ptrace is refused (planted)\n", stderr); _exit(2); }
    if (RETRY(ptrace(PTRACE_TRACEME, 0, NULL, NULL)) != 0) { perror("ptrace is refused"); _exit(2); }
    raise(SIGSTOP);
    _exit(cell == 'b' ? 0 : 3);
  }
  int st, ok = 0;
  if (RETRY(waitpid(c, &st, 0)) != c) return 1;
  if (!WIFSTOPPED(st)) return 1;
  int fd = open_mem(c);
  char b = 'b';
  if (fd >= 0 && RETRY(pwrite(fd, &b, 1, (off_t)(uintptr_t)&cell)) == 1) ok = 1;
  else perror("/proc/<pid>/mem is refused");
  RETRY(ptrace(PTRACE_CONT, c, NULL, NULL));
  if (RETRY(waitpid(c, &st, 0)) != c) return 1;
  return ok && WIFEXITED(st) && WEXITSTATUS(st) == 0 ? 0 : 1;
}

int main(int argc, char **argv) {
  const char *plant = getenv("SCR_RECORD_PLANT");
  plant_eintr = plant != NULL && strcmp(plant, "eintr") == 0;
  if (argc == 2 && strcmp(argv[1], "--probe") == 0) return probe();
  const char *env_target = getenv("SCR_RECORD_TARGET"), *env_log = getenv("SCR_LAYOUT_PROFILE_OUT"), *env_pid = getenv("SCR_LAYOUT_PROFILE_PID");
  if (env_target == NULL || env_log == NULL) { fputs("scr_record: SCR_RECORD_TARGET and SCR_LAYOUT_PROFILE_OUT are required\n", stderr); return FAILED; }
  char *prog = strdup(env_target), *log = strdup(env_log), *status = malloc(strlen(env_log) + 8);
  int midway = plant != NULL && strcmp(plant, "midway") == 0;
  if (prog == NULL || log == NULL || status == NULL) die("memory");
  sprintf(status, "%s.status", log);
  status_path = status;
  Elf64_Ehdr eh;
  uint64_t statics[2][2] = {{0, 0}, {0, 0}};
  int dynamic = 0;
  load_symbols(prog, &eh, statics, &dynamic);

  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_sigaction = on_sig;
  sa.sa_flags = SA_SIGINFO; /* no SA_RESTART: a signal ends the wait below */
  const int caught[] = {SIGUSR1, SIGUSR2, SIGALRM, SIGHUP, SIGINT, SIGQUIT, SIGTERM};
  for (size_t i = 0; i < sizeof caught / sizeof caught[0]; i++) sigaction(caught[i], &sa, NULL);

  if (env_pid != NULL) {
    FILE *pf = fopen(env_pid, "w");
    if (pf != NULL) { fprintf(pf, "%d\n", (int)getpid()); fclose(pf); }
  }

  pid_t child = fork();
  if (child < 0) die("fork");
  if (child == 0) {
    /* the training run keeps its code pages (a returned page loses its breakpoints) and runs everything else the drops run, so the
     * order has it: only the system call is left out. The shipped program is not touched */
    setenv("SCR_TEXT_DROP_DRY", "1", 1);
    unsetenv("SCR_RECORD_TARGET");
    unsetenv("SCR_RECORD_PLANT");
    if (RETRY(ptrace(PTRACE_TRACEME, 0, NULL, NULL)) != 0) die("ptrace is refused");
    argv[0] = prog;
    execv(prog, argv);
    die("starting the program");
  }
  int st;
  if (RETRY(waitpid(child, &st, 0)) != child || !WIFSTOPPED(st)) return FAILED; /* the child said why */
  if (RETRY(ptrace(PTRACE_SETOPTIONS, child, NULL,
                   (void *)(long)(PTRACE_O_TRACECLONE | PTRACE_O_TRACEFORK | PTRACE_O_TRACEVFORK | PTRACE_O_TRACEEXEC | PTRACE_O_EXITKILL))) != 0)
    die("PTRACE_SETOPTIONS");
  uint64_t entry = auxv_entry(child);
  base = entry - eh.e_entry;
  memfd = open_mem(child);
  if (memfd < 0) die("/proc/<pid>/mem");
  for (size_t k = 0; k < nfns; k++)
    if (RETRY(pread(memfd, &fns[k].orig, 1, (off_t)(base + fns[k].off))) != 1) die("reading the program's code");
  if (!dynamic)
    for (int kind = 0; kind < 2; kind++)
      for (int j = 0; j < 2; j++)
        if (statics[kind][j] != 0) add_extra(base + statics[kind][j], kind);
  note("attached");
  /* a static program's listen/accept are entries of the table too: the extra list wins for them, see the trap below */
  arm_all();
  struct itimerval it;
  it.it_interval.tv_sec = 0;
  it.it_interval.tv_usec = WINDOW_MS * 1000;
  it.it_value = it.it_interval;
  setitimer(ITIMER_REAL, &it, NULL);
  RETRY(ptrace(PTRACE_CONT, child, NULL, NULL));

  static pid_t tids[MAX_TIDS];
  size_t ntids = 1;
  tids[0] = child;
  int recording = 1, status_of_child = 0, libc_done = !dynamic;
  for (;;) {
    if (got_forward) { kill(child, got_forward); got_forward = 0; }
    if (got_usr1) { got_usr1 = 0; epoch++; window++; if (recording) arm_all(); }
    if (got_alarm) { got_alarm = 0; window++; if (recording) arm_all(); }
    pid_t t = waitpid(-1, &st, __WALL);
    if (t < 0) {
      if (errno == EINTR) continue;
      die("waiting for the program");
    }
    size_t at = 0;
    while (at < ntids && tids[at] != t) at++;
    if (WIFEXITED(st) || WIFSIGNALED(st)) {
      if (t == child) { status_of_child = st; break; }
      if (at < ntids) tids[at] = tids[--ntids];
      continue;
    }
    if (!WIFSTOPPED(st)) continue;
    int sig = WSTOPSIG(st), ev = st >> 16, deliver = sig;
    if (ev == PTRACE_EVENT_CLONE || ev == PTRACE_EVENT_VFORK || ev == PTRACE_EVENT_FORK) deliver = 0;
    else if (ev == PTRACE_EVENT_EXEC) {
      if (t != child) { RETRY(ptrace(PTRACE_DETACH, t, NULL, NULL)); if (at < ntids) tids[at] = tids[--ntids]; continue; } /* another program now */
      recording = 0; /* the program replaced itself: its code is gone */
      deliver = 0;
    } else if (sig == SIGSTOP && at == ntids) {
      /* the first stop of a new thread or child. A forked child (its own memory) is given the program back and let go */
      if (tgid_of(t) != child && !(recording && shares_memory(t, entry))) {
        if (recording) disarm_child(t);
        RETRY(ptrace(PTRACE_DETACH, t, NULL, NULL));
        continue;
      }
      if (ntids < MAX_TIDS) tids[ntids++] = t;
      deliver = 0;
    } else if (sig == SIGSTOP) {
      deliver = 0; /* a stop of the training run is not passed on: delivered back to a traced thread it would stop again for ever */
    } else if (sig == SIGTRAP) {
      struct user_regs_struct r;
      siginfo_t si;
      if (recording && RETRY(ptrace(PTRACE_GETREGS, t, NULL, &r)) == 0 && RETRY(ptrace(PTRACE_GETSIGINFO, t, NULL, &si)) == 0 && si.si_code > 0) {
        uint64_t addr = r.rip - 1;
        int ours = 0;
        Fn key;
        key.off = addr - base;
        Fn *f = bsearch(&key, fns, nfns, sizeof *fns, by_off);
        for (int i = 0; i < nextras; i++) {
          if (extras[i].addr != addr) continue;
          ours = 1;
          if (extras[i].armed) {
            if (extras[i].is_accept) accepts++;
            else listens++;
            poke(memfd, addr, extras[i].orig);
            extras[i].armed = 0;
          }
        }
        if (f != NULL) {
          if (f->armed) {
            traps++;
            if (!f->seen || f->epoch != epoch) { f->seen = 1; f->epoch = epoch; f->first = seq++; }
            if (f->mark != window) { f->mark = window; f->windows++; }
            poke(memfd, addr, f->orig);
            f->armed = 0;
          }
          ours = 1;
        }
        if (ours) {
          r.rip = addr;
          RETRY(ptrace(PTRACE_SETREGS, t, NULL, &r));
          deliver = 0;
          if (midway && traps > 100) raise(SIGKILL); /* planted: the recorder dies half way, and EXITKILL takes the program with it */
        }
      }
    }
    /* the loader has mapped the C library by the time the program's first window ends; look once it has run some code */
    if (!libc_done && recording && traps > 0) {
      load_libc(child);
      libc_done = 1;
      for (int i = 0; i < nextras; i++) { poke(memfd, extras[i].addr, 0xCC); extras[i].armed = 1; }
    }
    RETRY(ptrace(PTRACE_CONT, t, NULL, (void *)(long)deliver));
  }
  write_log(log);
  if (WIFSIGNALED(status_of_child)) {
    signal(WTERMSIG(status_of_child), SIG_DFL);
    raise(WTERMSIG(status_of_child));
    return 128 + WTERMSIG(status_of_child);
  }
  return WEXITSTATUS(status_of_child);
}
