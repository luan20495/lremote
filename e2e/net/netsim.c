// Network simulator: joins network namespaces through TUN and sets delay, loss and bandwidth for each pair.
// Usage: netsim ns1 ns2 ns3   (the i-th ns gets 10.9.i.2 and 2001:db8:9:i::2). Commands on stdin: "a b delay_ms jitter_ms loss_% kbit queue_ms block"
// NETSIM_OUT=<file>: writes down every packet as it arrives: from, to (16 bits each), length (32 bits), the packet.
// block: 0 nothing, 1 everything, 4 only IPv4, 6 only IPv6. For IPv6, give each ns an address and a default route on sim0.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <fcntl.h>
#include <linux/if.h>
#include <linux/if_tun.h>
#include <poll.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <time.h>
#include <unistd.h>
#define MAXN 8
#define Q 8192
typedef struct { double at; int len; unsigned char *b; } Pkt;
typedef struct { double delay, jitter, loss, kbit, queue; int block; double free_at, last; Pkt q[Q]; int h, t; } Link;
static Link L[MAXN][MAXN];
static int fd[MAXN], n;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static double rnd(void) { return rand() / (RAND_MAX + 1.0); }
int main(int argc, char **argv) {
  n = argc - 1;
  int home = open("/proc/self/ns/net", O_RDONLY);
  for (int i = 0; i < n; i++) {
    char p[128], c[512];
    snprintf(p, sizeof p, "/run/netns/%s", argv[i + 1]);
    int ns = open(p, O_RDONLY);
    if (ns < 0 || setns(ns, CLONE_NEWNET)) { perror(p); return 1; }
    fd[i] = open("/dev/net/tun", O_RDWR | O_NONBLOCK);
    struct ifreq r = {0};
    strcpy(r.ifr_name, "sim0");
    r.ifr_flags = IFF_TUN | IFF_NO_PI;
    if (ioctl(fd[i], TUNSETIFF, &r)) { perror("tun"); return 1; }
    snprintf(c, sizeof c, "ip link set lo up; ip addr add 10.9.%d.2/24 dev sim0; ip link set sim0 up txqueuelen 5000; ip route add default via 10.9.%d.1", i + 1, i + 1);
    if (system(c)) return 1;
    setns(home, CLONE_NEWNET);
    for (int j = 0; j < n; j++) L[i][j] = (Link){.queue = 200};
  }
  puts("ready"); fflush(stdout);
  static unsigned char buf[65536];
  FILE *out = getenv("NETSIM_OUT") ? fopen(getenv("NETSIM_OUT"), "wb") : 0;
  for (;;) {
    struct pollfd pf[MAXN + 1];
    for (int i = 0; i < n; i++) pf[i] = (struct pollfd){fd[i], POLLIN, 0};
    pf[n] = (struct pollfd){0, POLLIN, 0};
    double t = now(), next = 1e18;
    for (int i = 0; i < n; i++) for (int j = 0; j < n; j++) { Link *l = &L[i][j]; if (l->h != l->t && l->q[l->h].at < next) next = l->q[l->h].at; }
    double w = next - t; if (w > 50) w = 50; if (w < 0) w = 0;
    struct timespec ts = {0, (long)(w * 1e6)};
    ppoll(pf, n + 1, &ts, 0);
    if (pf[n].revents & (POLLIN | POLLHUP)) {
      char line[256]; int k = 0; char ch;
      while (k < 255 && read(0, &ch, 1) == 1 && ch != '\n') line[k++] = ch;
      if (!k) { if (out) fclose(out); return 0; }
      line[k] = 0; int a, b, bl; double d, jt, ls, kb, qu;
      if (sscanf(line, "%d %d %lf %lf %lf %lf %lf %d", &a, &b, &d, &jt, &ls, &kb, &qu, &bl) == 8)
        for (int x = 0; x < 2; x++) { Link *l = x ? &L[b - 1][a - 1] : &L[a - 1][b - 1]; l->delay = d; l->jitter = jt; l->loss = ls; l->kbit = kb; l->queue = qu; l->block = bl; }
      if (out) fflush(out);
      puts("ok"); fflush(stdout);
    }
    t = now();
    for (int i = 0; i < n; i++) if (pf[i].revents & POLLIN) for (int k = 0; k < 64; k++) {
      int len = read(fd[i], buf, sizeof buf);
      if (len < 20) break;
      static const unsigned char V6[7] = {0x20, 0x01, 0x0d, 0xb8, 0, 9, 0};
      int v = buf[0] >> 4, j;
      if (v == 4 && buf[16] == 10 && buf[17] == 9) j = buf[18] - 1;
      else if (v == 6 && len >= 40 && !memcmp(buf + 24, V6, 7)) j = buf[31] - 1;
      else continue;
      if (j < 0 || j >= n || j == i) continue;
      Link *l = &L[i][j];
      if (l->block == 1 || l->block == v || rnd() * 100 < l->loss || (l->t + 1) % Q == l->h) continue;
      double out = l->free_at > t ? l->free_at : t;
      if (l->kbit > 0) out += len * 8 / l->kbit;
      if (out - t > l->queue) continue;
      l->free_at = out;
      double at = out + l->delay + rnd() * l->jitter;
      if (at < l->last) at = l->last;
      l->last = at;
      Pkt *p = &l->q[l->t]; p->at = at; p->len = len; p->b = malloc(len); memcpy(p->b, buf, len); l->t = (l->t + 1) % Q;
    }
    t = now();
    for (int i = 0; i < n; i++) for (int j = 0; j < n; j++) { Link *l = &L[i][j]; while (l->h != l->t && l->q[l->h].at <= t) { Pkt *p = &l->q[l->h]; if (out) { unsigned short who[2] = {i + 1, j + 1}; fwrite(who, 2, 2, out); fwrite(&p->len, 4, 1, out); fwrite(p->b, 1, p->len, out); } if (write(fd[j], p->b, p->len) < 0) {} free(p->b); l->h = (l->h + 1) % Q; } }
  }
}
