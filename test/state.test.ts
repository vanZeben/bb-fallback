import { describe, expect, it } from "vitest";
import { DEFAULT_HOLD_MS, emptyState, parseHoldUntil, pickAccount } from "../src/state.js";

const NOW = 1_800_000_000_000;
const h = (o: Record<string, string>) => new Headers(o);

describe("parseHoldUntil", () => {
  it("uses the unified reset header (epoch seconds)", () => {
    const reset = NOW / 1000 + 3600;
    expect(parseHoldUntil(h({ "anthropic-ratelimit-unified-reset": String(reset) }), NOW)).toBe(reset * 1000);
  });
  it("accepts an ISO unified reset", () => {
    const iso = new Date(NOW + 60_000).toISOString();
    expect(parseHoldUntil(h({ "anthropic-ratelimit-unified-reset": iso }), NOW)).toBe(NOW + 60_000);
  });
  it("prefers retry-after (seconds) when both are present", () => {
    const headers = h({ "retry-after": "30", "anthropic-ratelimit-unified-reset": String(NOW / 1000 + 9999) });
    expect(parseHoldUntil(headers, NOW)).toBe(NOW + 30_000);
  });
  it("accepts an HTTP-date retry-after", () => {
    expect(parseHoldUntil(h({ "retry-after": new Date(NOW + 90_000).toUTCString() }), NOW)).toBe(NOW + 90_000);
  });
  it("falls back to 5h when absent, malformed or already past", () => {
    expect(parseHoldUntil(h({}), NOW)).toBe(NOW + DEFAULT_HOLD_MS);
    expect(parseHoldUntil(h({ "retry-after": "soon" }), NOW)).toBe(NOW + DEFAULT_HOLD_MS);
    expect(parseHoldUntil(h({ "anthropic-ratelimit-unified-reset": String(NOW / 1000 - 5) }), NOW)).toBe(NOW + DEFAULT_HOLD_MS);
  });
});

describe("pickAccount", () => {
  it("prefers primary, then fallback, then whichever hold ends first", () => {
    const s = emptyState();
    expect(pickAccount(s, NOW)).toBe("primary");
    s.heldUntil.primary = NOW + 10;
    expect(pickAccount(s, NOW)).toBe("fallback");
    s.heldUntil.fallback = NOW + 5;
    expect(pickAccount(s, NOW)).toBe("fallback");
    s.heldUntil.fallback = NOW + 50;
    expect(pickAccount(s, NOW)).toBe("primary");
  });
});
