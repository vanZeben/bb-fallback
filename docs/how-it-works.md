# How Claude Fallback works

This page is for people who want to understand or change the plugin's internals. For setup and
the command list, read the [README](../README.md).

- [Architecture](#architecture)
- [Which machines are routed](#which-machines-are-routed)
- [A request, step by step](#a-request-step-by-step)
- [Failover and holds](#failover-and-holds)
- [Data and secrets](#data-and-secrets)
- [Limits](#limits)

## Architecture

Claude Fallback is a server-side bb plugin: one entry (`server.ts`) that runs inside the bb
server. It has no app UI. It does three things:

1. registers HTTP routes for the Anthropic endpoints Claude Code uses,
2. contributes environment variables to Claude Code threads on the machines you selected,
3. registers the `bb fallback` command.

| File | Role |
|---|---|
| `server.ts` | Settings and secrets, the proxy routes, the env contribution, the CLI. Wiring and I/O only. |
| `src/proxy.ts` | The proxy: hub-token check, header filtering, account choice, `429` failover and retry. |
| `src/state.ts` | Hold state as pure functions: which account is held until when, and how a reset time is read from headers. |
| `src/env.ts` | The env decision as a pure function: who gets which variables. |

<p align="center"><img src="assets/diagrams/request-flow.svg" width="100%" alt="How a request travels. Claude Code on a selected machine sends its Anthropic request to the bb server with the hub token. The plugin checks the hub token, picks the primary account unless it is held, swaps in that account's token and forwards the request to api.anthropic.com. The response streams back."></p>

## Which machines are routed

For each `claude-code` thread, the plugin is asked what environment to add. It answers with
nothing unless all three of these hold:

- routing is **enabled** (`bb fallback enable`),
- the thread's machine is on the **host allowlist** (`bb fallback hosts add`),
- **both** account tokens are set and the hub token exists.

When they do, the thread gets four variables:

| Variable | Value | Why |
|---|---|---|
| `ANTHROPIC_BASE_URL` | the plugin's proxy path on your bb server | sends Claude Code's API traffic through the proxy |
| `ANTHROPIC_AUTH_TOKEN` | the hub token | the only credential the machine holds |
| `ENABLE_TOOL_SEARCH` | `true` | Claude Code turns tool search off behind a custom base URL; the proxy forwards the tool-reference blocks |
| `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL` | `1` | keeps the native Opus context window behind the proxy |

A machine that isn't routed gets an empty list: its threads keep their local `claude` login,
exactly as if the plugin weren't installed. bb reads provider environment when a thread's provider
session is constructed, so **threads must be restarted** to pick up or drop the routing.

<p align="center"><img src="assets/diagrams/host-allowlist.svg" width="100%" alt="Only the machines you list are routed. A thread is routed when routing is enabled, its machine is on the host allowlist and both account tokens are set; it then gets the proxy base URL, the hub token, tool search and the first-party flag. Any other machine gets nothing and keeps its own Claude login."></p>

The machine must be able to reach the bb server URL its daemon is configured with
(`BB_SERVER_URL`), because bb resolves the proxy's server path against it. If the machine has
none, bb drops the variable and warns in the thread, and that thread uses its local login.

## A request, step by step

1. Claude Code posts to `<bb server>/api/v1/plugins/fallback/http/v1/messages` (or
   `/v1/messages/count_tokens`, or `GET /v1/models`) with the hub token as its bearer token.
   bb plugin routes match exact paths, so these three are registered one by one.
2. The proxy answers `503` if routing is disabled and `401` if the hub token doesn't match
   (compared in constant time).
3. It buffers the request body so the request can be replayed.
4. It picks the account: the primary unless it is held, otherwise the fallback. If both are held
   and neither hold has ended, the proxy answers `429` itself without calling upstream (see
   below). If the earliest hold has ended, that account is tried, so a stale hold heals itself.
5. It builds the upstream headers from an allowlist of the inbound ones (`accept`, `content-type`,
   `user-agent`, `x-app`, and anything starting with `anthropic-` or `x-stainless-`), adds the
   `oauth-2025-04-20` beta flag to `anthropic-beta`, sets `Authorization: Bearer <account token>`
   and forwards to `https://api.anthropic.com`.
6. The response is passed back as it arrives, so streaming works. Hop-by-hop headers are dropped.

## Failover and holds

<p align="center"><img src="assets/diagrams/failover-sequence.svg" width="100%" alt="A failover, step by step. The primary returns a 429 with reset headers. The proxy holds the primary until the reset time, sends the same request to the fallback account, and streams the 200 back to Claude Code."></p>

When the first account answers `429`:

- The status line arrives before any body byte, so nothing has reached Claude Code yet and the
  request can be replayed safely. The `429` body is discarded.
- The account is **held until** the reset time: the `retry-after` header if it is valid and in the
  future, otherwise `anthropic-ratelimit-unified-reset` (seconds or milliseconds since the epoch,
  or a date), otherwise five hours from now. The hold is clamped to between one second and eight
  days.
- If the other account has a token and isn't held, the same request is sent there, once. That
  response is what Claude Code gets. If it is also a `429`, that account is held too and its `429`
  is returned.
- If the other account is held or has no token, the original `429` is returned.

While the primary is held, every request goes straight to the fallback. When the hold expires,
the next request goes to the primary again. A request is only retried before any response byte
reaches the client; a stream that fails after it started is passed through as is.

Holds are saved in the plugin's storage, so a server restart keeps them. `bb fallback release`
clears one by hand (for example after you switch subscriptions), and setting a new token for an
account clears that account's hold.

If Anthropic can't be reached, the proxy answers `502` and records the error; it does not fail
over on network errors.

## Data and secrets

| What | Where |
|---|---|
| Primary token, fallback token, hub token | bb plugin secrets: `0600` files in the plugin's data directory. Never in kv storage, logs, CLI or settings output, or any machine's environment. |
| Enabled flag and host allowlist | the plugin's key-value storage |
| Hold state: held-until time per account, the account used last, the last error message | the plugin's key-value storage |

No message text is stored. Request bodies are held in memory only for the length of a request.
The hub token is generated on first load. Claude tokens are never written to a response; the CLI
only says whether each is configured.

## Limits

- Only `/v1/messages`, `/v1/messages/count_tokens` and `/v1/models` are proxied.
- Tokens are long-lived ones from `claude setup-token`. There is no OAuth refresh flow, so a
  revoked or expired token shows up as upstream `401`s.
- A rate-limit error delivered *inside* a stream that already started with a `200` isn't
  detected; the next request gets the `429` and fails over.
- Every `429` is treated as a usage limit. A short per-minute `429` with a small `retry-after`
  holds the account only briefly.
- The bb server is in the request path of every routed machine, so it is a single point of
  failure for them.
- Using more than one Claude account is your responsibility under Anthropic's terms for your
  plans.

## Retry timing when both accounts are limited

BB's provider retry reads the reset time from the `429` that reaches Claude Code. When both
accounts are limited the proxy therefore returns a subscription-style `429` (a
`rate_limit_error` body) with `retry-after` (seconds, rounded up, at least 1),
`anthropic-ratelimit-unified-status: rejected`, `anthropic-ratelimit-unified-reset` and the
`-5h-` status/reset pair, all set to the **earliest** hold-until across the two accounts. A real
upstream `429` has its conflicting `retry-after` and `anthropic-ratelimit-unified-*` headers
replaced; a request that arrives while both holds are active is answered locally.
