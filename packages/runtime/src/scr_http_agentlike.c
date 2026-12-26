/* http.request with an agent that is not the runtime's Agent handle: an
 * object with addRequest (a program's class, or a package's). Node builds the
 * request without a socket, calls agent.addRequest(req, options), and the
 * agent hands the socket over through req.onSocket. Linked only into programs
 * that pass such an agent. */
#include <ctype.h>
#include <stdint.h>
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

/* What the caller handed to this request: the options object as written, and
 * the URL argument when there was one. Set while the request's arguments are
 * evaluated (nothing that can throw runs after it), used by that request. */
static ScrDyn *pending_options = NULL;
static ScrStr *pending_url = NULL;
static bool pending_headers = false; /* not yet turned into wire pairs */

static bool header_push(ScrArr *pairs, const ScrStr *name, const ScrDyn *v) {
  ScrStr *value;
  if (v->kind == SCR_DYN_STR) value = scr_str_retain(v->v.str);
  else if (v->kind == SCR_DYN_UNDEF) {
    char msg[256];
    int n = snprintf(msg, sizeof msg, "Invalid value \"undefined\" for header \"%.*s\"",
                     (int)(name->len < 180 ? name->len : 180), name->data);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_HTTP_INVALID_HEADER_VALUE");
    return false;
  } else value = scr_dyn_to_string(v, NULL);
  if (value == NULL) return false;
  scr_arr_push_ref(pairs, scr_str_retain((ScrStr *)name));
  scr_arr_push_ref(pairs, value);
  return true;
}

static void forget_pending(void);

/* Called on the native paths only, which need nothing else of the object: it is released here. */
static ScrArr *option_pairs(void) {
  if (!pending_headers || pending_options == NULL) return NULL;
  pending_headers = false;
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, 8);
  ScrDyn *h = scr_dyn_obj_key_get(pending_options, "headers", 7);
  if (h != NULL && h->kind == SCR_DYN_OBJ) {
    ScrDyn *keys = scr_dyn_obj_keys(h);
    for (size_t i = 0; keys != NULL && i < keys->v.arr.len && !scr_exc_pending(); i++) {
      const ScrStr *name = keys->v.arr.items[i]->v.str;
      ScrDyn *v = scr_dyn_obj_key_get(h, name->data, name->len);
      if (v == NULL) continue;
      if (v->kind == SCR_DYN_ARR) {
        for (size_t j = 0; j < v->v.arr.len; j++)
          if (!header_push(pairs, name, v->v.arr.items[j])) break;
      } else {
        header_push(pairs, name, v);
      }
      scr_dyn_release(v);
    }
    if (keys) scr_dyn_release(keys);
  }
  if (h) scr_dyn_release(h);
  forget_pending();
  if (scr_exc_pending()) {
    scr_arr_release(pairs);
    return NULL;
  }
  return pairs;
}

/* obj[key] when truthy, +1; NULL otherwise. */
static ScrDyn *truthy_member(ScrDyn *obj, const char *key) {
  ScrDyn *v = scr_dyn_obj_key_get(obj, key, strlen(key));
  if (v != NULL && !scr_dyn_truthy(v)) {
    scr_dyn_release(v);
    v = NULL;
  }
  return v;
}

/* Node's urlToHttpOptions, key for key and in its order. */
static bool url_options(ScrDyn *out, ScrStr *url) {
  ScrUrl *u = scr_url_new(url);
  if (u == NULL) return false;
  ScrStr *protocol = scr_url_protocol(u), *hostname = scr_url_hostname(u), *hash = scr_url_hash(u),
         *search = scr_url_search(u), *pathname = scr_url_pathname(u), *href = scr_url_href(u),
         *port = scr_url_port(u), *user = scr_url_username(u), *pass = scr_url_password(u);
  set_str(out, "protocol", protocol->data, protocol->len);
  if (hostname->len > 1 && hostname->data[0] == '[') set_str(out, "hostname", hostname->data + 1, hostname->len - 2);
  else set_str(out, "hostname", hostname->data, hostname->len);
  set_str(out, "hash", hash->data, hash->len);
  set_str(out, "search", search->data, search->len);
  set_str(out, "pathname", pathname->data, pathname->len);
  ScrStr *path = scr_str_concat(pathname, search);
  set_str(out, "path", path->data, path->len);
  set_str(out, "href", href->data, href->len);
  if (port->len) scr_dyn_obj_set(out, "port", 4, scr_dyn_new_num(strtod(port->data, NULL)));
  if (user->len || pass->len) {
    /* the URL holds these percent-encoded; Node hands them over decoded */
    ScrStr *du = scr_str_decode_uri_component(user), *dp = du ? scr_str_decode_uri_component(pass) : NULL;
    if (dp != NULL) {
      ScrStr *colon = scr_str_new(":", 1), *head = scr_str_concat(du, colon), *auth = scr_str_concat(head, dp);
      set_str(out, "auth", auth->data, auth->len);
      scr_str_release(colon);
      scr_str_release(head);
      scr_str_release(auth);
    }
    if (du) scr_str_release(du);
    if (dp) scr_str_release(dp);
  }
  ScrStr *all[] = { protocol, hostname, hash, search, pathname, path, href, port, user, pass };
  for (size_t i = 0; i < sizeof all / sizeof all[0]; i++) scr_str_release(all[i]);
  scr_url_release(u);
  return !scr_exc_pending();
}

static void copy_members(ScrDyn *out, ScrDyn *from, const char *skip) {
  ScrDyn *keys = scr_dyn_obj_keys(from);
  if (keys == NULL) return;
  for (size_t i = 0; i < keys->v.arr.len; i++) {
    const ScrStr *k = keys->v.arr.items[i]->v.str;
    if (skip != NULL && strcmp(k->data, skip) == 0) continue;
    ScrDyn *v = scr_dyn_obj_key_get(from, k->data, k->len);
    if (v != NULL) scr_dyn_obj_set(out, k->data, k->len, v);
  }
  scr_dyn_release(keys);
}

/* The object addRequest receives: the URL's parts, the caller's members over
 * them, a truthy signal removed (the request owns it), then the module's
 * default agent (https), port and host. Without the caller's object (an agent
 * that reached the request untyped) it is built from what the request got. */
static ScrDyn *request_options(int default_port, bool secure, ScrStr *host, double port, ScrStr *path,
                               ScrStr *method, ScrArr *header_pairs) {
  ScrDyn *opts = scr_dyn_new_obj();
  if (pending_options == NULL) {
    set_str(opts, "host", host->data, host->len);
    if (port >= 0) scr_dyn_obj_set(opts, "port", 4, scr_dyn_new_num(port));
    if (path->len) set_str(opts, "path", path->data, path->len);
    if (method->len) set_str(opts, "method", method->data, method->len);
    ScrDyn *headers = scr_dyn_new_obj();
    size_t n = (size_t)scr_arr_len(header_pairs);
    for (size_t i = 0; i + 1 < n; i += 2) {
      ScrStr *k = (ScrStr *)scr_arr_get_ref(header_pairs, (double)i);
      ScrStr *v = (ScrStr *)scr_arr_get_ref(header_pairs, (double)(i + 1));
      ScrDyn *old = scr_dyn_obj_get(headers, k->data, k->len);
      if (old == NULL) {
        set_str(headers, k->data, v->data, v->len);
      } else if (old->kind == SCR_DYN_ARR) {
        scr_dyn_arr_push(old, scr_dyn_new_str(v));
      } else {
        ScrDyn *list = scr_dyn_new_arr();
        scr_dyn_arr_push(list, scr_dyn_retain(old));
        scr_dyn_arr_push(list, scr_dyn_new_str(v));
        scr_dyn_obj_set(headers, k->data, k->len, list);
      }
      scr_str_release(k);
      scr_str_release(v);
    }
    scr_dyn_obj_set(opts, "headers", 7, headers);
  } else {
    if (pending_url != NULL && pending_url->len > 0 && !url_options(opts, pending_url)) {
      scr_dyn_release(opts);
      return NULL;
    }
    ScrDyn *signal = truthy_member(pending_options, "signal");
    copy_members(opts, pending_options, signal ? "signal" : NULL);
    if (signal) scr_dyn_release(signal);
  }
  if (secure) {
    scr_dyn_obj_set(opts, "_defaultAgent", 13, scr_http_agent_new(true, false, 1000, 1.0 / 0.0, 256, 0, -1));
  }
  ScrDyn *p = truthy_member(opts, "port");
  if (p == NULL) p = scr_dyn_new_num(default_port ? default_port : 80);
  scr_dyn_obj_set(opts, "port", 4, p);
  ScrDyn *h = truthy_member(opts, "hostname");
  if (h == NULL) h = truthy_member(opts, "host");
  if (h == NULL) {
    set_str(opts, "host", "localhost", 9);
  } else {
    scr_dyn_obj_set(opts, "host", 4, h);
  }
  return opts;
}

static void forget_pending(void) {
  if (pending_options) scr_dyn_release(pending_options);
  if (pending_url) scr_str_release(pending_url);
  pending_options = NULL;
  pending_url = NULL;
}

static ScrHttpClientReq *agent_dispatch(ScrStr *host, double port, ScrStr *path, ScrStr *method,
                                       double timeout_ms, ScrArr *header_pairs, bool auto_end,
                                       const ScrDyn *agent_c, ScrClosure *cb /*moves*/,
                                       ScrHttpRespFn fn, bool secure) {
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
  ScrDyn *def = pending_options != NULL ? truthy_member(pending_options, "defaultPort") : NULL;
  if (def == NULL) def = agent_member(agent, "defaultPort");
  int default_port = def != NULL && def->kind == SCR_DYN_NUM ? (int)def->v.num : 0;
  if (def) scr_dyn_release(def);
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

  ScrDyn *opts = request_options(default_port, secure, host, port, path, method, header_pairs);
  forget_pending(); /* used: nothing of this request's object outlives it */
  if (opts == NULL) {
    if (cb) scr_closure_release(cb);
    return NULL;
  }
  ScrDyn *pd = scr_dyn_obj_get(opts, "port", 4);
  double p = pd != NULL && pd->kind == SCR_DYN_NUM ? pd->v.num : port >= 0 ? port : default_port ? default_port : 80;

  ScrStr *sent_path = path->len ? scr_str_retain(path) : scr_str_new("/", 1);
  ScrStr *sent_method = method->len ? scr_str_retain(method) : scr_str_new("GET", 3);
  ScrArr *none = scr_arr_new(SCR_ELEM_STR, 0);
  ScrHttpClientReq *c = scr_http_request_socketless(host, p, sent_path, sent_method, timeout_ms, none,
                                                    NULL, fn, default_port);
  scr_str_release(sent_path);
  scr_str_release(sent_method);
  scr_arr_release(none);
  if (c == NULL) {
    if (cb) scr_closure_release(cb);
    scr_dyn_release(opts);
    return NULL;
  }
  if (!scr_http_own_new(c, opts, agent, keep, want, (double)default_port)) {
    if (cb) scr_closure_release(cb);
    scr_dyn_release(opts);
    scr_http_client_discard(c);
    scr_http_client_release(c);
    return NULL;
  }
  if (cb) scr_http_client_on_response(c, cb, fn, true);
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

static ScrHttpClientReq *agent_request(ScrStr *host, double port, ScrStr *path, ScrStr *method,
                                       double timeout_ms, ScrArr *header_pairs, bool auto_end,
                                       const ScrDyn *agent_c, ScrClosure *cb /*moves*/,
                                       ScrHttpRespFn fn, bool secure) {
  const char *outer = scr_error_builtin_frame;
  scr_error_builtin_frame = secure ? "\n    at request (node:https:1:1)" : "\n    at request (node:http:1:1)";
  ScrHttpClientReq *c = agent_dispatch(host, port, path, method, timeout_ms, header_pairs, auto_end, agent_c, cb, fn,
                                       secure);
  scr_error_builtin_frame = outer;
  forget_pending(); /* a request that threw before addRequest holds it still */
  return c;
}

static ScrError *agent_error(const ScrDyn *d) {
  return scr_dyn_is_error_encoding(d) ? scr_error_from_dyn(d) : scr_error_wrap_nonerr(d);
}

ScrDyn *scr_http_agent_like_value(ScrDyn *agent /*borrowed*/, ScrDyn *options /*borrowed*/,
                                  ScrStr *url /*borrowed*/) {
  scr_http_dyn_install();
  scr_http_agent_like = &agent_request;
  scr_http_agent_error = &agent_error;
  scr_http_agent_pairs = &option_pairs;
  if (pending_options) scr_dyn_release(pending_options);
  if (pending_url) scr_str_release(pending_url);
  pending_options = scr_dyn_retain(options);
  pending_url = scr_str_retain(url);
  pending_headers = true;
  return scr_dyn_retain(agent);
}

/* ── http.request(options) with options known only at run time ─────────── */

typedef ScrNetSocket *(*ScrHttpTlsDialFn)(double port, ScrStr *host, const ScrDyn *opts, ScrClosure *cb);

/* The callback createConnection receives, and what its return value goes through: (error, socket) into req.onSocket, once. */
static ScrDyn *opts_created_fn(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrDyn *req = (ScrDyn *)scr_box_get_ref(clo->caps[0]); /* +1 */
  if (req != NULL && req->kind == SCR_DYN_HANDLE) {
    ScrDyn *pass[2] = { argc > 1 ? args[1] : scr_dyn_undefined(), argc > 0 ? args[0] : scr_dyn_undefined() };
    scr_dyn_release(scr_dyn_invoke(req, "onSocket", pass, 2, "req.onSocket"));
    scr_box_set_ref(clo->caps[0], scr_dyn_retain(scr_dyn_undefined()));
  }
  scr_dyn_release(req);
  return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
}

/* agent.addRequest of the stand-in for a request with no agent: caps[0] is the TLS dialer's address (0 = plain). */
static ScrDyn *opts_dial_fn(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  if (argc < 2) return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *req = args[0];
  ScrDyn *opts = args[1];
  ScrDyn *cc = scr_dyn_obj_key_get(opts, "createConnection", 16);
  if (cc == NULL && scr_exc_pending()) return NULL;
  ScrDyn *created = NULL;
  if (cc != NULL && cc->kind == SCR_DYN_FUNC) {
    ScrClosure *done = scr_closure_new(NULL, 1);
    done->caps[0] = scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, &scr_dyn_trace_v);
    scr_box_set_ref(done->caps[0], scr_dyn_retain(req));
    ScrDyn *oncreate = scr_dyn_new_func(done, &opts_created_fn, 2, "(err, socket)", "oncreate");
    ScrDyn *pass[2] = { opts, oncreate };
    scr_dyn_this_push_dyn(opts);
    created = scr_dyn_call(cc, pass, 2, "options.createConnection");
    scr_dyn_this_pop();
    if (created != NULL && scr_dyn_truthy(created) && !scr_exc_pending()) {
      ScrDyn *ok[2] = { scr_dyn_new_null(), created };
      scr_dyn_release(scr_dyn_call(oncreate, ok, 2, "oncreate"));
      scr_dyn_release(ok[0]);
    }
    scr_dyn_release(oncreate);
  } else {
    /* Node's Agent dials the options themselves: path means a pipe there, so it is the socketPath. */
    ScrDyn *path = scr_dyn_obj_key_get(opts, "socketPath", 10);
    scr_dyn_obj_set(opts, "path", 4, path != NULL ? path : scr_dyn_retain(scr_dyn_undefined()));
    ScrHttpTlsDialFn tls = (ScrHttpTlsDialFn)(uintptr_t)scr_box_get_f64(clo->caps[0]);
    ScrNetSocket *sock = tls != NULL ? tls(-1, NULL, opts, NULL)
                                     : scr_net_connect_dyn(opts, scr_dyn_undefined(), scr_dyn_undefined());
    if (sock != NULL) {
      scr_http_client_assign_socket((ScrHttpClientReq *)req->v.handle.ptr, sock);
      scr_net_sock_release(sock);
    }
  }
  if (created) scr_dyn_release(created);
  if (cc) scr_dyn_release(cc);
  return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
}

/* http.request(options[, cb]) / https.request(options[, cb]) where `options` is a run-time value. The options' own agent takes the request
 * when it has one; otherwise createConnection (or a dial of the options) supplies the socket through a stand-in agent, so head, Host,
 * Authorization and Connection follow the ClientRequest of the own-agent path. */
ScrHttpClientReq *scr_http_request_opts(const ScrDyn *options /*borrowed*/, bool secure, bool auto_end, ScrClosure *cb /*moves, nullable*/,
                                        ScrHttpRespFn fn, void *tls_dial) {
  if (options->kind != SCR_DYN_OBJ && options->kind != SCR_DYN_OBJINST) {
    if (cb) scr_closure_release(cb);
    scr_dyn_arg_type_fail("options", "of type object", options);
    return NULL;
  }
  ScrDyn *agent = agent_member((ScrDyn *)options, "agent");
  if (agent == NULL && scr_exc_pending()) {
    if (cb) scr_closure_release(cb);
    return NULL;
  }
  if (agent != NULL) {
    ScrDyn *add = (agent->kind == SCR_DYN_OBJ || agent->kind == SCR_DYN_OBJINST) ? agent_member(agent, "addRequest") : NULL;
    if (add == NULL || add->kind != SCR_DYN_FUNC) {
      /* false, null, undefined, or the runtime's own Agent handle, which pools nothing: a connection of its own. */
      if (agent->kind == SCR_DYN_OBJ || agent->kind == SCR_DYN_OBJINST) {
        if (cb) scr_closure_release(cb);
        if (add) scr_dyn_release(add);
        scr_dyn_arg_type_fail("options.agent", "one of type Agent-like Object, undefined, or false", agent);
        scr_dyn_release(agent);
        return NULL;
      }
      scr_dyn_release(agent);
      agent = NULL;
    }
    if (add) scr_dyn_release(add);
  }
  if (agent == NULL) {
    ScrClosure *dial = scr_closure_new(NULL, 1);
    dial->caps[0] = scr_box_new(SCR_BOX_F64);
    scr_box_set_f64(dial->caps[0], (double)(uintptr_t)(secure ? tls_dial : NULL));
    agent = scr_dyn_new_obj();
    scr_dyn_obj_set(agent, "addRequest", 10, scr_dyn_new_func(dial, &opts_dial_fn, 2, "(req, options)", "addRequest"));
  }

  ScrDyn *h = truthy_member((ScrDyn *)options, "hostname");
  if (h == NULL) h = truthy_member((ScrDyn *)options, "host");
  ScrStr *host = h != NULL && h->kind == SCR_DYN_STR ? scr_str_retain(h->v.str) : scr_str_new("localhost", 9);
  if (h) scr_dyn_release(h);
  ScrDyn *p = truthy_member((ScrDyn *)options, "port");
  if (p == NULL) p = truthy_member((ScrDyn *)options, "defaultPort");
  double port = p != NULL ? scr_dyn_to_number(p) : secure ? 443 : 80;
  if (p) scr_dyn_release(p);
  ScrDyn *pa = truthy_member((ScrDyn *)options, "path");
  ScrStr *path = pa != NULL && pa->kind == SCR_DYN_STR ? scr_str_retain(pa->v.str) : scr_str_new("/", 1);
  if (pa) scr_dyn_release(pa);
  ScrDyn *me = truthy_member((ScrDyn *)options, "method");
  ScrStr *method = me != NULL && me->kind == SCR_DYN_STR ? scr_str_retain(me->v.str) : scr_str_new("GET", 3);
  if (me) scr_dyn_release(me);
  ScrDyn *t = truthy_member((ScrDyn *)options, "timeout");
  double timeout_ms = t != NULL && t->kind == SCR_DYN_NUM ? t->v.num : 0;
  if (t) scr_dyn_release(t);

  ScrStr *no_url = scr_str_new("", 0);
  scr_dyn_release(scr_http_agent_like_value(agent, (ScrDyn *)options, no_url));
  scr_str_release(no_url);
  ScrArr *none = scr_arr_new(SCR_ELEM_STR, 0);
  ScrHttpClientReq *c = scr_http_agent_like(host, port, path, method, timeout_ms, none, auto_end, agent, cb, fn, secure);
  scr_arr_release(none);
  scr_str_release(host);
  scr_str_release(path);
  scr_str_release(method);
  scr_dyn_release(agent);
  return c;
}

/* http.request / https.request / get over arguments only their values tell apart, as Node's ClientRequest reads them: a string or a URL
 * first is parsed and the options that follow merge over it; anything else is the options, and a function there is the callback. */
ScrHttpClientReq *scr_http_request_any(bool secure, const ScrDyn *input /*borrowed*/, const ScrDyn *options /*borrowed*/,
                                       const ScrDyn *cb /*borrowed*/, bool auto_end, ScrHttpRespFn fn, void *tls_dial) {
  ScrDyn *base = NULL;
  if (input->kind == SCR_DYN_STR) {
    base = scr_dyn_new_obj();
    if (!url_options(base, input->v.str)) {
      scr_dyn_release(base);
      return NULL;
    }
  } else if (input->kind == SCR_DYN_HANDLE || input->kind == SCR_DYN_OBJ || input->kind == SCR_DYN_OBJINST) {
    /* Node's isURL: an href and a protocol, and neither auth nor path. */
    ScrDyn *href = agent_member((ScrDyn *)input, "href");
    ScrDyn *protocol = agent_member((ScrDyn *)input, "protocol");
    ScrDyn *auth = agent_member((ScrDyn *)input, "auth");
    ScrDyn *path = agent_member((ScrDyn *)input, "path");
    bool url = href != NULL && href->kind == SCR_DYN_STR && protocol != NULL && scr_dyn_truthy(protocol) &&
               (auth == NULL || auth->kind == SCR_DYN_UNDEF) && (path == NULL || path->kind == SCR_DYN_UNDEF);
    bool parsed = true;
    if (url) {
      base = scr_dyn_new_obj();
      parsed = url_options(base, href->v.str);
    }
    if (href) scr_dyn_release(href);
    if (protocol) scr_dyn_release(protocol);
    if (auth) scr_dyn_release(auth);
    if (path) scr_dyn_release(path);
    if (!parsed || scr_exc_pending()) {
      if (base) scr_dyn_release(base);
      return NULL;
    }
  }
  const ScrDyn *listener = cb;
  const ScrDyn *over = options;
  if (base == NULL) {
    listener = options;
    over = input;
  }
  ScrDyn *merged;
  if (over->kind == SCR_DYN_FUNC) {
    listener = over;
    merged = base != NULL ? base : scr_dyn_new_obj();
  } else if (base == NULL && (over->kind == SCR_DYN_OBJ || over->kind == SCR_DYN_OBJINST)) {
    merged = scr_dyn_retain((ScrDyn *)over);
  } else {
    merged = base != NULL ? base : scr_dyn_new_obj();
    if (over->kind == SCR_DYN_OBJ) copy_members(merged, (ScrDyn *)over, NULL);
  }
  ScrDyn *protocol = truthy_member(merged, "protocol");
  const char *want = secure ? "https:" : "http:";
  if (protocol != NULL && protocol->kind == SCR_DYN_STR && strcmp(protocol->v.str->data, want) != 0) {
    ScrDyn *agent = truthy_member(merged, "agent");
    if (agent == NULL) {
      char msg[256];
      int n = snprintf(msg, sizeof msg, "Protocol \"%s\" not supported. Expected \"%s\"", protocol->v.str->data, want);
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n < sizeof msg ? (size_t)n : sizeof msg - 1, "ERR_INVALID_PROTOCOL");
      scr_dyn_release(protocol);
      scr_dyn_release(merged);
      return NULL;
    }
    scr_dyn_release(agent);
  }
  if (protocol) scr_dyn_release(protocol);
  ScrHttpClientReq *req = scr_http_request_opts(merged, secure, auto_end, NULL, fn, tls_dial);
  scr_dyn_release(merged);
  if (req != NULL && scr_dyn_truthy(listener)) {
    ScrDyn *self = scr_dyn_new_handle(req, SCR_DYNH_HTTP_CLIENT);
    ScrStr *event = scr_str_new("response", 8);
    ScrDyn *args[2] = { scr_dyn_new_str(event), (ScrDyn *)listener };
    scr_str_release(event);
    ScrStr *once = scr_str_new("once", 4);
    ScrDyn *answered = scr_dyn_invoke_key(self, once, args, 2, "once");
    if (answered) scr_dyn_release(answered);
    scr_str_release(once);
    scr_dyn_release(args[0]);
    scr_dyn_release(self);
    if (scr_exc_pending()) {
      scr_http_client_release(req);
      return NULL;
    }
  }
  return req;
}
