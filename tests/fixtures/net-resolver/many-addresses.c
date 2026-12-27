/* Preloaded in front of libc: "many.test" resolves to nineteen loopback
 * addresses nothing listens on and then 127.0.0.1, "none.test" to eighteen
 * that all refuse. Every other name is libc's. */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <netdb.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static char mine[] = "many-addresses";

typedef int (*resolve_fn)(const char *, const char *, const struct addrinfo *, struct addrinfo **);
typedef void (*free_fn)(struct addrinfo *);

int getaddrinfo(const char *node, const char *service, const struct addrinfo *hints, struct addrinfo **res) {
  int refusing = 0, listening = 0;
  if (node != NULL && strcmp(node, "many.test") == 0) refusing = 19, listening = 1;
  else if (node != NULL && strcmp(node, "none.test") == 0) refusing = 18;
  else return ((resolve_fn)dlsym(RTLD_NEXT, "getaddrinfo"))(node, service, hints, res);
  struct addrinfo **tail = res;
  *res = NULL;
  for (int i = 0; i < refusing + listening; i++) {
    struct addrinfo *ai = calloc(1, sizeof *ai + sizeof(struct sockaddr_in));
    if (ai == NULL) abort();
    struct sockaddr_in *sa = (struct sockaddr_in *)(ai + 1);
    char ip[16];
    snprintf(ip, sizeof ip, "127.0.0.%d", i < refusing ? i + 2 : 1);
    sa->sin_family = AF_INET;
    inet_pton(AF_INET, ip, &sa->sin_addr);
    ai->ai_family = AF_INET;
    ai->ai_socktype = SOCK_STREAM;
    ai->ai_protocol = IPPROTO_TCP;
    ai->ai_addr = (struct sockaddr *)sa;
    ai->ai_addrlen = sizeof *sa;
    ai->ai_canonname = mine;
    *tail = ai;
    tail = &ai->ai_next;
  }
  return 0;
}

void freeaddrinfo(struct addrinfo *res) {
  if (res == NULL || res->ai_canonname != mine) {
    ((free_fn)dlsym(RTLD_NEXT, "freeaddrinfo"))(res);
    return;
  }
  while (res != NULL) {
    struct addrinfo *next = res->ai_next;
    free(res);
    res = next;
  }
}
