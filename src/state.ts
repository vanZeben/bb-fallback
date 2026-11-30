// Hold state: which Claude account is rate-limited until when. Pure functions
// so failover decisions are testable without a server.

export type AccountName = "primary" | "fallback";
export const ACCOUNT_NAMES: readonly AccountName[] = ["primary", "fallback"];

export const DEFAULT_HOLD_MS = 5 * 60 * 60 * 1000; // the 5-hour window
export const MAX_HOLD_MS = 8 * 24 * 60 * 60 * 1000; // a little over the weekly window
const MIN_HOLD_MS = 1000;

export interface LastError {
  at: number;
  account: AccountName | null;
  message: string;
}

export interface HoldState {
  /** Epoch ms until which the account is held; 0 = not held. */
  heldUntil: Record<AccountName, number>;
  lastUsed: AccountName | null;
  lastError: LastError | null;
}

export function emptyState(): HoldState {
  return { heldUntil: { primary: 0, fallback: 0 }, lastUsed: null, lastError: null };
}

/** Tolerant read of persisted JSON: anything malformed collapses to "not held". */
export function normalizeState(raw: unknown): HoldState {
  const state = emptyState();
  if (typeof raw !== "object" || raw === null) return state;
  const r = raw as Record<string, unknown>;
  const held = r.heldUntil as Record<string, unknown> | undefined;
  for (const name of ACCOUNT_NAMES) {
    const v = held?.[name];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) state.heldUntil[name] = v;
  }
  if (r.lastUsed === "primary" || r.lastUsed === "fallback") state.lastUsed = r.lastUsed;
  const e = r.lastError as Record<string, unknown> | null | undefined;
  if (e && typeof e.at === "number" && typeof e.message === "string") {
    state.lastError = {
      at: e.at,
      account: e.account === "primary" || e.account === "fallback" ? e.account : null,
      message: e.message,
    };
  }
  return state;
}

export function isHeld(state: HoldState, name: AccountName, now: number): boolean {
  return state.heldUntil[name] > now;
}

export function other(name: AccountName): AccountName {
  return name === "primary" ? "fallback" : "primary";
}

/**
 * Primary unless held; fallback while primary is held. When both are held the
 * one whose hold ends first is tried (the caller returns whatever upstream says,
 * normally the 429), so a stale hold heals itself.
 */
export function pickAccount(state: HoldState, now: number): AccountName {
  if (!isHeld(state, "primary", now)) return "primary";
  if (!isHeld(state, "fallback", now)) return "fallback";
  return state.heldUntil.primary <= state.heldUntil.fallback ? "primary" : "fallback";
}

function parseEpoch(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) return numeric < 1e12 ? numeric * 1000 : numeric; // seconds or ms
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? null : date;
}

function parseRetryAfter(value: string, now: number): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) return now + seconds * 1000;
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? null : date;
}

/**
 * When a 429 should stop holding the account. `retry-after` wins when present
 * (it is the server's statement of when to retry); otherwise the unified reset
 * header; otherwise 5 hours. Past or absurd values are ignored/clamped.
 */
export function parseHoldUntil(headers: Headers, now: number): number {
  const candidates = [
    parseRetryAfter(headers.get("retry-after") ?? "", now),
    parseEpoch(headers.get("anthropic-ratelimit-unified-reset") ?? ""),
  ];
  for (const candidate of candidates) {
    if (candidate !== null && candidate > now) {
      return Math.min(Math.max(candidate, now + MIN_HOLD_MS), now + MAX_HOLD_MS);
    }
  }
  return now + DEFAULT_HOLD_MS;
}
