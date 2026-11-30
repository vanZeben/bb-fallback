// Anthropic Messages proxy with primary -> fallback failover on 429.
//
// Request headers are filtered to an allowlist and the oauth beta flag is added in upstreamHeaders().
import { createHash, timingSafeEqual } from "node:crypto";
import {
  type AccountName,
  type HoldState,
  isHeld,
  other,
  parseHoldUntil,
  pickAccount,
} from "./state.js";

export const OAUTH_BETA = "oauth-2025-04-20";
export const DEFAULT_UPSTREAM = "https://api.anthropic.com";

const ALLOWED_HEADERS = new Set(["accept", "content-type", "user-agent", "x-app"]);
const ALLOWED_PREFIXES = ["anthropic-", "x-stainless-"];
const DROPPED_RESPONSE_HEADERS = [
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "set-cookie",
];

export interface ProxyConfig {
  enabled: boolean;
  hubToken: string | null;
  tokens: Record<AccountName, string | null>;
}

export interface ProxyDeps {
  config(): ProxyConfig | Promise<ProxyConfig>;
  loadState(): Promise<HoldState>;
  saveState(state: HoldState): Promise<void>;
  fetch?: typeof fetch;
  now?: () => number;
  upstreamBaseUrl?: string;
  log?: { warn(message: string): void };
}

export interface Proxy {
  handle(request: Request): Promise<Response>;
  getState(): Promise<HoldState>;
  /** Clear a hold by hand (e.g. after switching subscriptions). */
  release(name: AccountName | "all"): Promise<void>;
}

function sha(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export function tokenMatches(presented: string | null, expected: string | null): boolean {
  if (presented === null || expected === null || expected === "") return false;
  return timingSafeEqual(sha(presented), sha(expected));
}

export function presentedToken(headers: Headers): string | null {
  // Header mode: the hub token rides in x-fallback-hub and Authorization carries
  // the machine's own claude.ai login, which is never forwarded upstream.
  const hub = headers.get("x-fallback-hub");
  if (hub !== null && hub.trim() !== "") return hub.trim();
  const auth = headers.get("authorization");
  if (auth !== null) {
    const match = /^Bearer\s+(.+)$/iu.exec(auth.trim());
    if (match?.[1]) return match[1].trim();
  }
  return headers.get("x-api-key");
}

export function upstreamHeaders(inbound: Headers, accountToken: string): Headers {
  const headers = new Headers();
  for (const [name, value] of inbound) {
    const lower = name.toLowerCase();
    if (ALLOWED_HEADERS.has(lower) || ALLOWED_PREFIXES.some((p) => lower.startsWith(p))) {
      headers.append(name, value);
    }
  }
  headers.delete("anthropic-beta");
  const betas = (inbound.get("anthropic-beta") ?? "")
    .split(",")
    .map((b) => b.trim())
    .filter((b) => b !== "");
  if (!betas.includes(OAUTH_BETA)) betas.push(OAUTH_BETA);
  headers.set("anthropic-beta", betas.join(","));
  headers.set("authorization", `Bearer ${accountToken}`);
  return headers;
}

/** The path after the plugin's `/http` mount, or null when it is not `/v1/...`. */
export function upstreamPath(url: URL): string | null {
  const mount = url.pathname.indexOf("/http/");
  const path = mount < 0 ? url.pathname : url.pathname.slice(mount + "/http".length);
  return path.startsWith("/v1/") ? path : null;
}

function errorResponse(status: number, message: string): Response {
  return Response.json(
    { type: "error", error: { type: status === 401 ? "authentication_error" : "api_error", message } },
    { status, headers: { "cache-control": "no-store" } },
  );
}

/** Soonest end of the two holds. Only meaningful while both accounts are held. */
function earliestHold(state: HoldState): { name: AccountName; until: number } {
  return state.heldUntil.primary <= state.heldUntil.fallback
    ? { name: "primary", until: state.heldUntil.primary }
    : { name: "fallback", until: state.heldUntil.fallback };
}

function bothHeld(state: HoldState, at: number): boolean {
  return isHeld(state, "primary", at) && isHeld(state, "fallback", at);
}

/**
 * Headers that make a 429 read as a subscription-window limit with a known
 * reset. They round-trip through parseHoldUntil: retry-after is seconds
 * (ceil, min 1) and the unified resets are epoch seconds.
 */
function resetHeaders(untilMs: number, at: number): Headers {
  const epoch = String(Math.ceil(untilMs / 1000));
  const headers = new Headers();
  headers.set("retry-after", String(Math.max(1, Math.ceil((untilMs - at) / 1000))));
  headers.set("anthropic-ratelimit-unified-status", "rejected");
  headers.set("anthropic-ratelimit-unified-reset", epoch);
  headers.set("anthropic-ratelimit-unified-5h-status", "rejected");
  headers.set("anthropic-ratelimit-unified-5h-reset", epoch);
  return headers;
}

function bothLimitedMessage(untilMs: number): string {
  return `Both Claude accounts are rate limited; the earliest frees up at ${new Date(untilMs).toISOString()}`;
}

/** A locally built 429, used when both accounts are held and upstream would only refuse. */
function synthesized429(untilMs: number, at: number): Response {
  const headers = resetHeaders(untilMs, at);
  headers.set("content-type", "application/json");
  headers.set("cache-control", "no-store");
  return Response.json(
    { type: "error", error: { type: "rate_limit_error", message: bothLimitedMessage(untilMs) } },
    { status: 429, headers },
  );
}

/** Upstream's 429 with its conflicting reset headers swapped for the earliest hold's. */
function rewrite429(upstream: Response, untilMs: number, at: number): Response {
  const response = passThrough(upstream);
  for (const name of [...response.headers.keys()]) {
    if (name === "retry-after" || name.startsWith("anthropic-ratelimit-unified-")) response.headers.delete(name);
  }
  for (const [name, value] of resetHeaders(untilMs, at)) response.headers.set(name, value);
  return response;
}

function passThrough(upstream: Response): Response {
  const headers = new Headers(upstream.headers);
  for (const name of DROPPED_RESPONSE_HEADERS) headers.delete(name);
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

export function createProxy(deps: ProxyDeps): Proxy {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const base = (deps.upstreamBaseUrl ?? DEFAULT_UPSTREAM).replace(/\/+$/u, "");
  let cached: HoldState | null = null;

  async function state(): Promise<HoldState> {
    cached ??= await deps.loadState();
    return cached;
  }
  async function persist(next: HoldState): Promise<void> {
    cached = next;
    try {
      await deps.saveState(next);
    } catch (error) {
      deps.log?.warn(`could not persist fallback state: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function hold(name: AccountName, headers: Headers): Promise<void> {
    const at = now();
    const until = parseHoldUntil(headers, at);
    const current = await state();
    await persist({
      ...current,
      heldUntil: { ...current.heldUntil, [name]: until },
      lastError: {
        at,
        account: name,
        message: `429 from ${name}; held until ${new Date(until).toISOString()}`,
      },
    });
  }

  async function noteUsed(name: AccountName): Promise<void> {
    const current = await state();
    if (current.lastUsed !== name) await persist({ ...current, lastUsed: name });
  }

  /** Called with a real upstream 429 after holds are recorded. */
  async function bothLimitedResponse(upstream: Response): Promise<Response> {
    const current = await state();
    const at = now();
    if (!bothHeld(current, at)) return passThrough(upstream); // one account still usable
    const earliest = earliestHold(current);
    await persist({
      ...current,
      lastError: { at, account: null, message: bothLimitedMessage(earliest.until) },
    });
    return rewrite429(upstream, earliest.until, at);
  }

  return {
    async handle(request) {
      const url = new URL(request.url);
      const path = upstreamPath(url);
      if (path === null) return errorResponse(404, "Not found");

      const config = await deps.config();
      if (!config.enabled || config.hubToken === null) {
        return errorResponse(503, "Fallback proxy is disabled");
      }
      if (!tokenMatches(presentedToken(request.headers), config.hubToken)) {
        return errorResponse(401, "Invalid hub token");
      }

      // Buffer the body so the request can be replayed on the other account.
      const body =
        request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
      const target = `${base}${path}${url.search}`;

      const send = async (name: AccountName): Promise<Response | null> => {
        const token = config.tokens[name];
        if (token === null) return null;
        return doFetch(target, {
          method: request.method,
          headers: upstreamHeaders(request.headers, token),
          body,
          signal: request.signal,
        });
      };

      const bothConfigured = config.tokens.primary !== null && config.tokens.fallback !== null;

      // Both holds active: upstream would only refuse, so answer locally with the
      // earliest reset. An expired earliest hold falls through to pickAccount.
      if (bothConfigured) {
        const current = await state();
        const at = now();
        if (bothHeld(current, at)) {
          const earliest = earliestHold(current);
          await persist({
            ...current,
            lastError: { at, account: null, message: bothLimitedMessage(earliest.until) },
          });
          return synthesized429(earliest.until, at);
        }
      }

      const first = pickAccount(await state(), now());
      let response: Response | null;
      try {
        response = await send(first);
      } catch (error) {
        const message = `upstream request failed: ${error instanceof Error ? error.message : String(error)}`;
        const current = await state();
        await persist({ ...current, lastError: { at: now(), account: first, message } });
        return errorResponse(502, "Fallback proxy could not reach Anthropic");
      }
      if (response === null) return errorResponse(503, `The ${first} account token is not configured`);

      if (response.status === 429) {
        // The status line arrives before any body byte, so nothing has been
        // streamed to the client yet and replaying the request is safe.
        await hold(first, response.headers);
        const second = other(first);
        if (config.tokens[second] !== null && !isHeld(await state(), second, now())) {
          await response.body?.cancel().catch(() => undefined);
          try {
            const retry = await send(second);
            if (retry !== null) {
              if (retry.status === 429) {
                await hold(second, retry.headers);
                return bothLimitedResponse(retry);
              }
              await noteUsed(second);
              return passThrough(retry);
            }
          } catch (error) {
            const message = `retry on ${second} failed: ${error instanceof Error ? error.message : String(error)}`;
            const current = await state();
            await persist({ ...current, lastError: { at: now(), account: second, message } });
            return errorResponse(502, "Fallback proxy could not reach Anthropic");
          }
        }
        return bothLimitedResponse(response); // surface a 429 carrying the earliest reset
      }

      await noteUsed(first);
      return passThrough(response);
    },

    getState: state,

    async release(name) {
      const current = await state();
      const heldUntil = { ...current.heldUntil };
      for (const key of ["primary", "fallback"] as const) {
        if (name === "all" || name === key) heldUntil[key] = 0;
      }
      await persist({ ...current, heldUntil });
    },
  };
}
