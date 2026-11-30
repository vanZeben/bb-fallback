# Security policy

## Supported versions

Security fixes go into the latest release. bb users who installed Claude Fallback from the
marketplace receive them through bb's plugin updates.

| Version | Supported |
|---|---|
| Latest 0.x release | ✅ |
| Older releases | ❌ (please update) |

## Reporting a vulnerability

**Please don't open a public issue, and never paste a real token into one.** Use GitHub's
private reporting instead:
[Security → Report a vulnerability](https://github.com/vanZeben/bb-fallback/security/advisories/new).

Include what you found, how to reproduce it, and what an attacker could do with it. You'll get
a first response within a week. Once a fix is released, the advisory is published with credit
to you, unless you'd rather stay anonymous.

**If you think a token leaked** (a Claude token from `claude setup-token`, or the hub token),
revoke or replace the Claude token in that account's settings at Anthropic, then store a new one
with `bb fallback account set <primary|fallback> --token-stdin`. If the hub token may have leaked,
report it privately as above; it only works against your bb server, and only while routing is
enabled.

## What Claude Fallback can and can't do

bb plugins run with full trust inside the bb server, so it's worth knowing this plugin's
footprint when you assess a report:

- **Claude tokens.** The primary and fallback tokens are bb plugin secrets (settings marked
  `secret`, kept in `0600` files under the plugin's data directory). They are read only to set the
  `Authorization` header of a request to `api.anthropic.com`. They are not written to the key-value
  store, logs, CLI responses, error messages or the environment of any machine.
- **Hub token.** A random per-plugin token that selected machines present to the proxy. It is the
  only credential a machine holds, and it is useless against Anthropic directly. A request without
  it gets `401`; the check is constant-time.
- **Host allowlist.** Only machines you add with `bb fallback hosts add` get the proxy's
  environment variables. Everyone else is untouched.
- **What is proxied.** Only `POST /v1/messages`, `POST /v1/messages/count_tokens` and
  `GET /v1/models`, forwarded to `https://api.anthropic.com`. Only an allowlist of request headers
  is forwarded. Request bodies are buffered in memory so a request can be retried, and are not
  stored.
- **What is stored.** Whether routing is enabled, the host allowlist, and the hold state (until
  when each account is held, which account was used last, and the last error message). No message
  text and no tokens.
- **No other network access.** The plugin makes no requests except to `api.anthropic.com`.

The proxy is part of the path of every request from the machines you select, so the bb server is
a single point of failure for them. Issues in bb itself, in Claude Code or at Anthropic belong
with those projects.

Using more than one Claude account, and routing subscription tokens through a proxy, is your
decision under Anthropic's terms.
