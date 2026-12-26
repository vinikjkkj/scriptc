/* http.request with an agent that is not the runtime's Agent handle: an
 * object with addRequest (a program's class, or a package's). Node builds the
 * request without a socket, calls agent.addRequest(req, options), and the
 * agent hands the socket over through req.onSocket. Linked only into programs
 * that pass such an agent. */
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "scr_runtime.h"

/* agent[key], +1; NULL when absent (or with an exception pending). */
static ScrDyn *agent_member(ScrDyn *agent, const char *key) {
  if (agent->kind == SCR_DYN_OBJINST) {
    ScrStr *k = scr_str_new(key, strlen(key));
    ScrDyn *v = scr_dyn_objinst_member_get(agent, k);
    scr_str_release(k);
    return v;
  }
  return scr_dyn_obj_key_get(agent, key, strlen(key));
}

static void set_str(ScrDyn *obj, const char *key, const char *data, size_t len) {
  ScrStr *s = scr_str_new(data, len);
  scr_dyn_obj_set(obj, key, strlen(key), scr_dyn_new_str(s));
  scr_str_release(s);
}

static bool pairs_have(ScrArr *pairs, const char *name) {
  size_t n = (size_t)scr_arr_len(pairs), len = strlen(name);
  bool found = false;
  for (size_t i = 0; i + 1 < n && !found; i += 2) {
    ScrStr *h = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
    if (h->len == len) {
      size_t j = 0;
      while (j < len && tolower((unsigned char)h->data[j]) == name[j]) j++;
      found = j == len;
    }
    scr_str_release(h);
  }
  return found;
}

static void pairs_push(ScrArr *pairs, const char *name, const char *value) {
  scr_arr_push_ref(pairs, scr_str_new(name, strlen(name)));
  scr_arr_push_ref(pairs, scr_str_new(value, strlen(value)));
}

static ScrHttpClientReq *agent_request(ScrStr *host, double port, ScrStr *path, ScrStr *method,
                                       double timeout_ms, ScrArr *header_pairs, bool auto_end,
                                       const ScrDyn *agent_c, ScrClosure *cb /*moves*/,
                                       ScrHttpRespFn fn, bool secure, bool url_form) {
  ScrDyn *agent = (ScrDyn *)agent_c;
  ScrDyn *add = agent_member(agent, "addRequest");
  if (add == NULL || add->kind != SCR_DYN_FUNC) {
    if (add) scr_dyn_release(add);
    if (cb) scr_closure_release(cb);
    if (!scr_exc_pending())
      scr_dyn_arg_type_fail("options.agent", "one of type Agent-like Object, undefined, or false", agent);
    return NULL;
  }
  scr_dyn_release(add);
  const char *want = secure ? "https:" : "http:";
  ScrDyn *proto = agent_member(agent, "protocol");
  if (proto != NULL && proto->kind == SCR_DYN_STR && proto->v.str->len > 0 &&
      strcmp(proto->v.str->data, want) != 0) {
    char msg[256];
    int n = snprintf(msg, sizeof msg, "Protocol \"%s\" not supported. Expected \"%s\"", want,
                     proto->v.str->data);
    scr_dyn_release(proto);
    if (cb) scr_closure_release(cb);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n < sizeof msg ? (size_t)n : sizeof msg - 1,
                             "ERR_INVALID_PROTOCOL");
    return NULL;
  }
  if (proto) scr_dyn_release(proto);
  ScrDyn *def = agent_member(agent, "defaultPort");
  int default_port = def != NULL && def->kind == SCR_DYN_NUM ? (int)def->v.num : 0;
  if (def) scr_dyn_release(def);
  double p = port >= 0 ? port : default_port ? default_port : 80;
  /* shouldKeepAlive: false only for a non-keepAlive agent with unbounded sockets */
  ScrDyn *ka = agent_member(agent, "keepAlive");
  ScrDyn *max = agent_member(agent, "maxSockets");
  bool keep = (ka != NULL && scr_dyn_truthy(ka)) ||
              (max != NULL && max->kind == SCR_DYN_NUM && max->v.num - max->v.num == 0);
  if (ka) scr_dyn_release(ka);
  if (max) scr_dyn_release(max);
  if (scr_exc_pending()) {
    if (cb) scr_closure_release(cb);
    return NULL;
  }

  /* the head: the caller's headers, then Host, then Connection */
  size_t npairs = (size_t)scr_arr_len(header_pairs);
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, npairs + 4);
  for (size_t i = 0; i < npairs; i++) scr_arr_push_ref(pairs, scr_arr_get_ref(header_pairs, (double)i));
  if (!pairs_have(header_pairs, "host")) {
    bool v6 = memchr(host->data, ':', host->len) != NULL;
    char value[600];
    int n = snprintf(value, sizeof value, "%s%.*s%s", v6 ? "[" : "", (int)(host->len < 512 ? host->len : 512),
                     host->data, v6 ? "]" : "");
    if ((int)p != default_port) snprintf(value + n, sizeof value - (size_t)n, ":%d", (int)p);
    pairs_push(pairs, "Host", value);
  }
  if (!pairs_have(header_pairs, "connection")) pairs_push(pairs, "Connection", keep ? "keep-alive" : "close");

  ScrStr *sent_path = path->len ? scr_str_retain(path) : scr_str_new("/", 1);
  ScrStr *sent_method = method->len ? scr_str_retain(method) : scr_str_new("GET", 3);
  ScrHttpClientReq *c = scr_http_request_socketless(host, p, sent_path, sent_method, timeout_ms, pairs,
                                                    cb, fn, default_port);
  scr_str_release(sent_path);
  scr_str_release(sent_method);
  scr_arr_release(pairs);
  if (c == NULL) return NULL;

  ScrDyn *opts = scr_dyn_new_obj();
  if (url_form) {
    set_str(opts, "protocol", want, strlen(want));
    set_str(opts, "hostname", host->data, host->len);
  }
  if (path->len) set_str(opts, "path", path->data, path->len);
  scr_dyn_obj_set(opts, "port", 4, scr_dyn_new_num(p));
  if (method->len) set_str(opts, "method", method->data, method->len);
  ScrDyn *headers = scr_dyn_new_obj();
  for (size_t i = 0; i + 1 < npairs; i += 2) {
    ScrStr *n = (ScrStr *)scr_arr_get_ref(header_pairs, (double)i);
    ScrStr *v = (ScrStr *)scr_arr_get_ref(header_pairs, (double)(i + 1));
    scr_dyn_obj_set(headers, n->data, n->len, scr_dyn_new_str(v));
    scr_str_release(n);
    scr_str_release(v);
  }
  if (npairs > 0) scr_dyn_obj_set(opts, "headers", 7, headers);
  else scr_dyn_release(headers);
  set_str(opts, "host", host->data, host->len);

  ScrDyn *req = scr_dyn_new_handle(c, SCR_DYNH_HTTP_CLIENT);
  ScrDyn *args[2] = { req, opts };
  ScrDyn *r = scr_dyn_invoke(agent, "addRequest", args, 2, "agent.addRequest");
  scr_dyn_release(r);
  scr_dyn_release(req);
  scr_dyn_release(opts);
  if (scr_exc_pending()) {
    scr_http_client_release(c);
    return NULL;
  }
  if (auto_end) scr_http_client_end(c);
  return c;
}

static ScrError *agent_error(const ScrDyn *d) {
  return scr_dyn_is_error_encoding(d) ? scr_error_from_dyn(d) : scr_error_wrap_nonerr(d);
}

ScrDyn *scr_http_agent_like_value(ScrDyn *agent /*borrowed*/) {
  scr_http_dyn_install();
  scr_http_agent_like = &agent_request;
  scr_http_agent_error = &agent_error;
  return scr_dyn_retain(agent);
}
