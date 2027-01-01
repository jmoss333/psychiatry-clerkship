/* Moves "today" forward for a command and everything it starts. Linux only.
 *
 *   cc -shared -fPIC -o /tmp/clock_ahead.so bin/clock_ahead.c -ldl
 *   CLOCK_AHEAD_DAYS=60 LD_PRELOAD=/tmp/clock_ahead.so date
 *
 * Used by bin/expiring_tests.py; bin/clock_ahead.mjs does the same inside a browser run.
 *
 * It changes two things: reads of the wall clock, and file times, so that a file written a moment
 * ago still looks new. Sleeps and ordinary timeouts are untouched. A program that waits until a
 * wall-clock time would wait the extra days; none here does, and the weekly job's own time limit
 * turns such a hang into a failed run, never a clean one. libfaketime was tried first and is not
 * used: its processes share one clock that the first subshell to exit deletes, which failed about
 * thirty gate steps at random (2027-01-01), and it breaks some sleeps.
 *
 * git keeps real file times: it compares them with the times already saved in its index.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>
#include <utime.h>

#define NEXT(type, name, ...) ((type(*)(__VA_ARGS__))dlsym(RTLD_NEXT, name))

static long ahead(void) {
  const char *days = getenv("CLOCK_AHEAD_DAYS");
  return days ? atol(days) * 86400L : 0;
}

static long files(void) { return strncmp(program_invocation_short_name, "git", 3) ? ahead() : 0; }

/* ---- the wall clock ---- */
int clock_gettime(clockid_t id, struct timespec *t) {
  static int (*real)(clockid_t, struct timespec *);
  if (!real) real = NEXT(int, "clock_gettime", clockid_t, struct timespec *);
  int r = real(id, t);
  if (!r && (id == CLOCK_REALTIME || id == CLOCK_REALTIME_COARSE)) t->tv_sec += ahead();
  return r;
}

int gettimeofday(struct timeval *restrict t, void *restrict zone) {
  struct timespec now;
  (void)zone;
  if (clock_gettime(CLOCK_REALTIME, &now)) return -1;
  t->tv_sec = now.tv_sec;
  t->tv_usec = now.tv_nsec / 1000;
  return 0;
}

time_t time(time_t *t) {
  struct timespec now;
  clock_gettime(CLOCK_REALTIME, &now);
  if (t) *t = now.tv_sec;
  return now.tv_sec;
}

/* ---- file times, read ---- */
#define MOVED(type) \
  static int moved_##type(int r, struct type *s) { \
    if (!r) { long by = files(); s->st_atim.tv_sec += by; s->st_mtim.tv_sec += by; s->st_ctim.tv_sec += by; } \
    return r; \
  }
MOVED(stat)
MOVED(stat64)
#define STATS(name, type, lname, fname, atname) \
  int name(const char *restrict p, struct type *restrict s) { return moved_##type(NEXT(int, #name, const char *, struct type *)(p, s), s); } \
  int lname(const char *restrict p, struct type *restrict s) { return moved_##type(NEXT(int, #lname, const char *, struct type *)(p, s), s); } \
  int fname(int f, struct type *s) { return moved_##type(NEXT(int, #fname, int, struct type *)(f, s), s); } \
  int atname(int d, const char *restrict p, struct type *restrict s, int fl) { \
    return moved_##type(NEXT(int, #atname, int, const char *, struct type *, int)(d, p, s, fl), s); }
STATS(stat, stat, lstat, fstat, fstatat)
STATS(stat64, stat64, lstat64, fstat64, fstatat64)

/* The names programs built against an older C library use for the same calls (Python does). */
#define OLD_STATS(name, type, lname, fname, atname) \
  int name(int v, const char *p, struct type *s) { return moved_##type(NEXT(int, #name, int, const char *, struct type *)(v, p, s), s); } \
  int lname(int v, const char *p, struct type *s) { return moved_##type(NEXT(int, #lname, int, const char *, struct type *)(v, p, s), s); } \
  int fname(int v, int f, struct type *s) { return moved_##type(NEXT(int, #fname, int, int, struct type *)(v, f, s), s); } \
  int atname(int v, int d, const char *p, struct type *s, int fl) { \
    return moved_##type(NEXT(int, #atname, int, int, const char *, struct type *, int)(v, d, p, s, fl), s); }
OLD_STATS(__xstat, stat, __lxstat, __fxstat, __fxstatat)
OLD_STATS(__xstat64, stat64, __lxstat64, __fxstat64, __fxstatat64)

static long moved_statx(long r, struct statx *s) {
  if (!r) {
    long by = files();
    s->stx_atime.tv_sec += by; s->stx_mtime.tv_sec += by; s->stx_ctime.tv_sec += by; s->stx_btime.tv_sec += by;
  }
  return r;
}

int statx(int d, const char *restrict p, int fl, unsigned mask, struct statx *restrict s) {
  return (int)moved_statx(NEXT(int, "statx", int, const char *, int, unsigned, struct statx *)(d, p, fl, mask, s), s);
}

/* Node reads file times this way. Reading six arguments whatever the call is what the C library's
   own syscall() does on the machines this runs on. */
long syscall(long n, ...) {
  static long (*real)(long, ...);
  long a[6];
  va_list args;
  va_start(args, n);
  for (int i = 0; i < 6; i++) a[i] = va_arg(args, long);
  va_end(args);
  if (!real) real = (long (*)(long, ...))dlsym(RTLD_NEXT, "syscall");
  long r = real(n, a[0], a[1], a[2], a[3], a[4], a[5]);
  return n == SYS_statx ? moved_statx(r, (struct statx *)a[4]) : r;
}

/* ---- file times, written ---- */
static const struct timespec *back(const struct timespec *in, struct timespec *out) {
  if (!in) return in;
  for (int i = 0; i < 2; i++) {
    out[i] = in[i];
    if (in[i].tv_nsec != UTIME_NOW && in[i].tv_nsec != UTIME_OMIT) out[i].tv_sec -= files();
  }
  return out;
}

int utimensat(int d, const char *p, const struct timespec t[2], int fl) {
  struct timespec out[2];
  return NEXT(int, "utimensat", int, const char *, const struct timespec *, int)(d, p, back(t, out), fl);
}

int futimens(int f, const struct timespec t[2]) {
  struct timespec out[2];
  return NEXT(int, "futimens", int, const struct timespec *)(f, back(t, out));
}

int utimes(const char *p, const struct timeval t[2]) {
  if (!t) return utimensat(AT_FDCWD, p, NULL, 0);
  struct timespec at[2] = {{t[0].tv_sec, t[0].tv_usec * 1000}, {t[1].tv_sec, t[1].tv_usec * 1000}};
  return utimensat(AT_FDCWD, p, at, 0);
}

int utime(const char *p, const struct utimbuf *t) {
  if (!t) return utimensat(AT_FDCWD, p, NULL, 0);
  struct timespec at[2] = {{t->actime, 0}, {t->modtime, 0}};
  return utimensat(AT_FDCWD, p, at, 0);
}
