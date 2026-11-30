import { createProxy, type Proxy, type ProxyConfig } from "../src/proxy.js";
import { emptyState, type HoldState } from "../src/state.js";

export const HUB = "hub-secret";
export const PRIMARY = "tok-primary";
export const FALLBACK = "tok-fallback";
export const T0 = 1_800_000_000_000;

export interface Call {
  url: string;
  headers: Headers;
  body: string;
  token: string;
}

/** A scripted upstream: one responder per call, in order. */
export function fakeUpstream(responders: Array<(call: Call) => Response>) {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call: Call = {
      url: String(input),
      headers,
      body: init?.body ? new TextDecoder().decode(init.body as ArrayBuffer) : "",
      token: (headers.get("authorization") ?? "").replace(/^Bearer /, ""),
    };
    calls.push(call);
    const responder = responders[calls.length - 1] ?? responders[responders.length - 1];
    return responder(call);
  }) as typeof fetch;
  return { calls, fetch: fetchFn };
}

export const ok = () => new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
export const limited = (headers: Record<string, string> = {}) =>
  new Response('{"type":"error","error":{"type":"rate_limit_error"}}', { status: 429, headers });

export function makeProxy(
  fetchFn: typeof fetch,
  opts: { now?: () => number; store?: { state: HoldState }; config?: Partial<ProxyConfig> } = {},
): { proxy: Proxy; store: { state: HoldState } } {
  const store = opts.store ?? { state: emptyState() };
  const proxy = createProxy({
    config: () => ({
      enabled: true,
      hubToken: HUB,
      tokens: { primary: PRIMARY, fallback: FALLBACK },
      ...opts.config,
    }),
    loadState: async () => structuredClone(store.state),
    saveState: async (s) => {
      store.state = structuredClone(s);
    },
    fetch: fetchFn,
    now: opts.now ?? (() => T0),
  });
  return { proxy, store };
}

export function req(init: { token?: string | null; body?: string; headers?: Record<string, string>; path?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token !== null) headers.set("authorization", `Bearer ${init.token ?? HUB}`);
  return new Request(`http://bb.local/api/v1/plugins/fallback/http${init.path ?? "/v1/messages"}`, {
    method: "POST",
    headers,
    body: init.body ?? '{"model":"m"}',
  });
}
