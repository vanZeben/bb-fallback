import { describe, expect, it } from "vitest";
import { OAUTH_BETA } from "../src/proxy.js";
import { emptyState } from "../src/state.js";
import { FALLBACK, HUB, PRIMARY, T0, fakeUpstream, limited, makeProxy, ok, req } from "./helpers.js";

describe("hub token", () => {
  it("rejects a missing or wrong token without touching upstream", async () => {
    const up = fakeUpstream([ok]);
    const { proxy } = makeProxy(up.fetch);
    expect((await proxy.handle(req({ token: null }))).status).toBe(401);
    expect((await proxy.handle(req({ token: "nope" }))).status).toBe(401);
    expect(up.calls).toHaveLength(0);
  });

  it("accepts the token via x-api-key as well", async () => {
    const up = fakeUpstream([ok]);
    const { proxy } = makeProxy(up.fetch);
    const res = await proxy.handle(req({ token: null, headers: { "x-api-key": HUB } }));
    expect(res.status).toBe(200);
  });

  it("is closed when disabled or when no hub token is stored", async () => {
    const up = fakeUpstream([ok]);
    expect((await makeProxy(up.fetch, { config: { enabled: false } }).proxy.handle(req())).status).toBe(503);
    expect((await makeProxy(up.fetch, { config: { hubToken: null } }).proxy.handle(req({ token: "" }))).status).toBe(503);
    expect(up.calls).toHaveLength(0);
  });

  it("only serves /v1/*", async () => {
    const up = fakeUpstream([ok]);
    const { proxy } = makeProxy(up.fetch);
    expect((await proxy.handle(req({ path: "/admin" }))).status).toBe(404);
  });
});

describe("auth header rewrite", () => {
  it("swaps the hub token for the account token, merges betas, and filters headers", async () => {
    const up = fakeUpstream([ok]);
    const { proxy } = makeProxy(up.fetch);
    await proxy.handle(
      req({
        headers: {
          "x-api-key": "should-not-leak",
          cookie: "session=1",
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "tools-2024,  interleaved-thinking-2025",
          "x-stainless-os": "linux",
          "content-type": "application/json",
          "user-agent": "claude-cli/x",
          "x-forwarded-for": "10.0.0.1",
        },
      }),
    );
    const [call] = up.calls;
    expect(call.url).toBe("https://api.anthropic.com/v1/messages");
    expect(call.token).toBe(PRIMARY);
    expect(call.headers.get("authorization")).not.toContain(HUB);
    expect(call.headers.get("anthropic-beta")).toBe(`tools-2024,interleaved-thinking-2025,${OAUTH_BETA}`);
    expect(call.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(call.headers.get("x-stainless-os")).toBe("linux");
    expect(call.headers.get("user-agent")).toBe("claude-cli/x");
    expect(call.headers.get("x-api-key")).toBeNull();
    expect(call.headers.get("cookie")).toBeNull();
    expect(call.headers.get("x-forwarded-for")).toBeNull();
  });

  it("does not duplicate the oauth beta and adds it when none was sent", async () => {
    const up = fakeUpstream([ok, ok]);
    const { proxy } = makeProxy(up.fetch);
    await proxy.handle(req({ headers: { "anthropic-beta": OAUTH_BETA } }));
    await proxy.handle(req());
    expect(up.calls[0].headers.get("anthropic-beta")).toBe(OAUTH_BETA);
    expect(up.calls[1].headers.get("anthropic-beta")).toBe(OAUTH_BETA);
  });

  it("forwards count_tokens and the query string", async () => {
    const up = fakeUpstream([ok]);
    const { proxy } = makeProxy(up.fetch);
    await proxy.handle(req({ path: "/v1/messages/count_tokens?beta=true" }));
    expect(up.calls[0].url).toBe("https://api.anthropic.com/v1/messages/count_tokens?beta=true");
  });
});

describe("failover", () => {
  it("on 429 holds primary until the reset header and retries once on fallback with the same body", async () => {
    const reset = T0 / 1000 + 7200;
    const up = fakeUpstream([() => limited({ "anthropic-ratelimit-unified-reset": String(reset) }), ok]);
    const { proxy, store } = makeProxy(up.fetch);
    const res = await proxy.handle(req({ body: '{"model":"x","n":1}' }));
    expect(res.status).toBe(200);
    expect(up.calls.map((c) => c.token)).toEqual([PRIMARY, FALLBACK]);
    expect(up.calls[1].body).toBe('{"model":"x","n":1}');
    expect(store.state.heldUntil.primary).toBe(reset * 1000);
    expect(store.state.heldUntil.fallback).toBe(0);
    expect(store.state.lastUsed).toBe("fallback");
  });

  it("falls back to a 5 hour hold when the 429 carries no reset", async () => {
    const up = fakeUpstream([() => limited(), ok]);
    const { proxy, store } = makeProxy(up.fetch);
    await proxy.handle(req());
    expect(store.state.heldUntil.primary).toBe(T0 + 5 * 3600_000);
  });

  it("sends everything to fallback while primary is held", async () => {
    const up = fakeUpstream([() => limited({ "retry-after": "600" }), ok, ok, ok]);
    const { proxy } = makeProxy(up.fetch);
    await proxy.handle(req());
    await proxy.handle(req());
    await proxy.handle(req());
    expect(up.calls.map((c) => c.token)).toEqual([PRIMARY, FALLBACK, FALLBACK, FALLBACK]);
  });

  it("goes back to primary once the hold expires", async () => {
    let now = T0;
    const up = fakeUpstream([() => limited({ "retry-after": "600" }), ok, ok, ok]);
    const { proxy } = makeProxy(up.fetch, { now: () => now });
    await proxy.handle(req()); // primary 429 -> fallback
    now = T0 + 599_000;
    await proxy.handle(req()); // still held -> fallback
    now = T0 + 601_000;
    await proxy.handle(req()); // expired -> primary
    expect(up.calls.map((c) => c.token)).toEqual([PRIMARY, FALLBACK, FALLBACK, PRIMARY]);
  });

  it("keeps the hold across a restart (state is persisted)", async () => {
    const up1 = fakeUpstream([() => limited({ "retry-after": "3600" }), ok]);
    const first = makeProxy(up1.fetch);
    await first.proxy.handle(req());
    const up2 = fakeUpstream([ok]);
    const second = makeProxy(up2.fetch, { store: first.store }); // new proxy instance, same store
    await second.proxy.handle(req());
    expect(up2.calls.map((c) => c.token)).toEqual([FALLBACK]);
  });

  it("returns the upstream 429 when both accounts are limited, retrying only once", async () => {
    const up = fakeUpstream([() => limited({ "retry-after": "60" }), () => limited({ "retry-after": "120" })]);
    const { proxy, store } = makeProxy(up.fetch);
    const res = await proxy.handle(req());
    expect(res.status).toBe(429);
    expect(up.calls).toHaveLength(2);
    expect(store.state.heldUntil.primary).toBe(T0 + 60_000);
    expect(store.state.heldUntil.fallback).toBe(T0 + 120_000);
    // Both held and unexpired: the next request is answered locally, upstream is not called.
    const again = await proxy.handle(req());
    expect(again.status).toBe(429);
    expect(up.calls).toHaveLength(2);
  });

  it("does not retry non-429 errors", async () => {
    const up = fakeUpstream([() => new Response("{}", { status: 500 })]);
    const { proxy } = makeProxy(up.fetch);
    expect((await proxy.handle(req())).status).toBe(500);
    expect(up.calls).toHaveLength(1);
  });

  it("cannot fail over when the fallback token is not configured", async () => {
    const up = fakeUpstream([() => limited({ "retry-after": "60" })]);
    const { proxy } = makeProxy(up.fetch, { config: { tokens: { primary: PRIMARY, fallback: null } } });
    expect((await proxy.handle(req())).status).toBe(429);
    expect(up.calls).toHaveLength(1);
  });

  it("release clears a hold by hand", async () => {
    const store = { state: { ...emptyState(), heldUntil: { primary: T0 + 99_999, fallback: 0 } } };
    const up = fakeUpstream([ok]);
    const { proxy } = makeProxy(up.fetch, { store });
    await proxy.release("primary");
    await proxy.handle(req());
    expect(up.calls[0].token).toBe(PRIMARY);
  });
});

describe("both accounts limited", () => {
  const epoch = (ms: number) => String(Math.ceil(ms / 1000));
  const expectResetHeaders = (res: Response, untilMs: number, at = T0) => {
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe(String(Math.max(1, Math.ceil((untilMs - at) / 1000))));
    expect(res.headers.get("anthropic-ratelimit-unified-status")).toBe("rejected");
    expect(res.headers.get("anthropic-ratelimit-unified-reset")).toBe(epoch(untilMs));
    expect(res.headers.get("anthropic-ratelimit-unified-5h-status")).toBe("rejected");
    expect(res.headers.get("anthropic-ratelimit-unified-5h-reset")).toBe(epoch(untilMs));
  };

  it("reports primary's earlier reset when fallback's 429 carries a later one", async () => {
    const primaryUntil = T0 + 3600_000;
    const up = fakeUpstream([
      () => limited({ "retry-after": "3600" }),
      () => limited({ "retry-after": "14400", "anthropic-ratelimit-unified-reset": epoch(T0 + 14_400_000), "anthropic-ratelimit-unified-7d-status": "rejected" }),
    ]);
    const { proxy, store } = makeProxy(up.fetch);
    const res = await proxy.handle(req());
    expectResetHeaders(res, primaryUntil);
    expect(res.headers.get("anthropic-ratelimit-unified-7d-status")).toBeNull();
    expect((await res.json()).error.type).toBe("rate_limit_error");
    expect(store.state.lastError?.message).toMatch(/Both Claude accounts are rate limited; the earliest frees up at/);
  });

  it("reports fallback's reset when it is earlier than primary's", async () => {
    const fallbackUntil = T0 + 1800_000;
    const up = fakeUpstream([() => limited({ "retry-after": "7200" }), () => limited({ "retry-after": "1800" })]);
    const { proxy } = makeProxy(up.fetch);
    expectResetHeaders(await proxy.handle(req()), fallbackUntil);
  });

  it("covers a 429 on primary while fallback is already held", async () => {
    const store = { state: { ...emptyState(), heldUntil: { primary: 0, fallback: T0 + 600_000 } } };
    const up = fakeUpstream([() => limited({ "retry-after": "7200" })]);
    const { proxy } = makeProxy(up.fetch, { store });
    // fallback is held, so primary is tried; its later reset must not win
    expectResetHeaders(await proxy.handle(req()), T0 + 600_000);
    expect(up.calls).toHaveLength(1);
  });

  it("answers locally with the earliest reset when both holds are active on arrival", async () => {
    const store = { state: { ...emptyState(), heldUntil: { primary: T0 + 21_600_000, fallback: T0 + 36_540_000 } } };
    const up = fakeUpstream([ok]);
    const { proxy } = makeProxy(up.fetch, { store });
    const res = await proxy.handle(req());
    expect(up.calls).toHaveLength(0);
    expectResetHeaders(res, T0 + 21_600_000);
    expect(await res.json()).toEqual({
      type: "error",
      error: { type: "rate_limit_error", message: expect.stringContaining("Both Claude accounts are rate limited") },
    });
  });

  it("round-trips: the reported reset parses back to the earliest hold", async () => {
    const { parseHoldUntil } = await import("../src/state.js");
    const store = { state: { ...emptyState(), heldUntil: { primary: T0 + 5000, fallback: T0 + 9000 } } };
    const { proxy } = makeProxy(fakeUpstream([ok]).fetch, { store });
    const res = await proxy.handle(req());
    expect(parseHoldUntil(res.headers, T0)).toBe(T0 + 5000);
  });

  it("uses the account with the earliest hold once it has expired", async () => {
    let now = T0;
    const store = { state: { ...emptyState(), heldUntil: { primary: T0 + 1000, fallback: T0 + 60_000 } } };
    const up = fakeUpstream([ok]);
    const { proxy } = makeProxy(up.fetch, { store, now: () => now });
    now = T0 + 2000;
    expect((await proxy.handle(req())).status).toBe(200);
    expect(up.calls.map((c) => c.token)).toEqual([PRIMARY]);
  });
});

describe("streaming", () => {
  const sse = (chunks: string[], failAfter = false) => () => {
    const enc = new TextEncoder();
    let i = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (i < chunks.length) controller.enqueue(enc.encode(chunks[i++]));
        else if (failAfter) controller.error(new Error("boom"));
        else controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  it("passes an SSE stream through untouched", async () => {
    const up = fakeUpstream([sse(["event: a\n\n", "event: b\n\n"])]);
    const { proxy } = makeProxy(up.fetch);
    const res = await proxy.handle(req());
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(await res.text()).toBe("event: a\n\nevent: b\n\n");
  });

  it("does not retry once the stream has started, even if it dies mid-way", async () => {
    const up = fakeUpstream([sse(["event: a\n\n"], true), ok]);
    const { proxy, store } = makeProxy(up.fetch);
    const res = await proxy.handle(req());
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("event: a\n\n");
    await expect(reader.read()).rejects.toThrow("boom");
    expect(up.calls).toHaveLength(1); // fallback never contacted
    expect(store.state.heldUntil).toEqual({ primary: 0, fallback: 0 });
  });

  it("does not hold primary for a rate-limit error event inside a 200 stream", async () => {
    const up = fakeUpstream([sse(['event: error\ndata: {"error":{"type":"rate_limit_error"}}\n\n']), ok]);
    const { proxy, store } = makeProxy(up.fetch);
    await (await proxy.handle(req())).text();
    expect(up.calls).toHaveLength(1);
    expect(store.state.heldUntil.primary).toBe(0);
  });
});


import { presentedToken as _pt } from "../src/proxy.js";
describe("presentedToken header mode", () => {
  it("prefers x-fallback-hub over the machine's own Authorization", () => {
    const h = new Headers({ authorization: "Bearer users-claude-ai-oauth", "x-fallback-hub": "hub" });
    expect(_pt(h)).toBe("hub");
  });
});
