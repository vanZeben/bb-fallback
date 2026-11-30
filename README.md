<p align="center">
  <img src="docs/assets/hero.svg" alt="Claude Fallback: the same Claude Code thread carries on across a usage limit. Turn 41 is served by the primary account; at turn 42 the primary returns a 429, so it is held and the request is retried on the fallback account; turns 43 and 44 are served by the fallback; at turn 58 the hold has ended and the primary serves again." width="100%">
</p>

<p align="center">
  <a href="#install"><b>Install</b></a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#setup"><b>Setup</b></a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="docs/how-it-works.md"><b>How it works</b></a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="CHANGELOG.md"><b>Changelog</b></a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="CONTRIBUTING.md"><b>Contributing</b></a>&nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="https://github.com/sponsors/vanZeben">♥&nbsp;Sponsor</a>
</p>

<p align="center">
  <a href="https://github.com/vanZeben/bb-fallback/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/vanZeben/bb-fallback?sort=semver&label=release&color=f5b041"></a>
  <a href="https://github.com/vanZeben/bb-fallback/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/vanZeben/bb-fallback/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Works with bb 0.50 and later" src="https://img.shields.io/badge/bb-%E2%89%A5%200.50-1f2632">
  <a href="LICENSE.md"><img alt="MIT license" src="https://img.shields.io/github/license/vanZeben/bb-fallback?color=1f2632"></a>
</p>

---

**Claude Fallback is a [bb](https://getbb.app) plugin that keeps Claude Code threads on the machines you select running when your primary Claude account hits its usage limit: the same thread carries on, on a second account.**

When the 5-hour or weekly limit stops a long-running thread, you normally wait for the reset or swap logins by hand. Claude Fallback sits in the request path of the machines you choose. It sends their Claude Code traffic to your primary account, and when the primary answers with a `429` it holds the primary until the time Anthropic reports, retries that same request on your fallback account, and returns to the primary when the hold ends. Machines you haven't selected are not touched.

## Why Claude Fallback

- **The thread keeps going.** The request that hit the limit is retried on the fallback account before any response reaches Claude Code, so there is no failed turn to re-send.
- **Only the machines you pick.** A host allowlist decides who is routed. A machine that isn't on it gets no environment changes and keeps its local `claude` login.
- **Back on the primary by itself.** The hold ends at the reset time from Anthropic's headers (`retry-after`, else `anthropic-ratelimit-unified-reset`, else five hours), and traffic returns to the primary. Holds survive a server restart.
- **Tokens stay on the server.** Both accounts use long-lived tokens from `claude setup-token`, stored as bb plugin secrets. The machines only ever hold a random hub token that works only against your bb server.
- **No UI to learn.** Everything is `bb fallback …`, and `bb fallback status` shows which account is active and until when the other is held.

## How it works

<p align="center"><img src="docs/assets/diagrams/failover-sequence.svg" width="100%" alt="A failover, step by step. Claude Code posts a request to the Fallback proxy with the hub token. The proxy forwards it to the primary account. The primary returns a 429 with reset headers. The proxy holds the primary until the reset time and sends the same request to the fallback account. The fallback returns a 200 that streams back to Claude Code, so the thread carries on. While the hold lasts, requests go straight to the fallback; when it ends, traffic returns to the primary."></p>

```
Claude Code (selected machine)                 bb-server                           Anthropic
  ANTHROPIC_BASE_URL = <server>/api/v1/plugins/fallback/http
  ANTHROPIC_AUTH_TOKEN = hub token  ───────►  verify hub token
                                              swap in account token (primary)  ───►  api.anthropic.com
                                              429? hold primary, retry once on fallback
```

- The server plugin is an Anthropic Messages proxy (`POST /v1/messages`,
  `POST /v1/messages/count_tokens`, `GET /v1/models`, including streaming SSE).
- For `claude-code` threads on machines in the allowlist it injects
  `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (a random per-plugin hub token),
  `ENABLE_TOOL_SEARCH=true` and `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1`.
- Two accounts, `primary` and `fallback`, each a long-lived OAuth token from
  `claude setup-token`. They are stored as BB plugin secrets (0600 files under the
  plugin's data dir) and never appear in settings output, logs or CLI responses.
  The machines only ever see the hub token.
- **Failover:** requests go to primary. A `429` marks primary held until the reset
  time (`retry-after`, else `anthropic-ratelimit-unified-reset`, else 5 hours) and
  the same request is retried once on fallback. While primary is held everything
  goes to fallback; when the hold expires traffic returns to primary. If both are
  limited the proxy returns a `429` whose `retry-after` and
  `anthropic-ratelimit-unified-*` reset headers carry the **earliest** hold-until of
  the two accounts, so BB's provider retry schedules the retry for when the first
  account is usable again. If both holds are already active it answers locally
  without calling upstream. Holds are persisted, so a server restart
  keeps them.
- A request is only retried before any response byte reaches the client. A stream
  that fails after it started is passed through as-is.

[How it works](docs/how-it-works.md) has the details and the other two diagrams.

## Install

From bb: **Settings → Plugins**, search for **Claude Fallback**, and install.

From a terminal:

```sh
bb plugin install git:https://github.com/vanZeben/bb-fallback
```

Claude Fallback needs bb 0.50 or later and a self-hosted machine to route. It has no app UI.

## Setup

1. On each Claude account run `claude setup-token` and copy the token it prints.
2. Store them (the token is read from stdin so it stays out of shell history and `ps`):
   ```sh
   pbpaste | bb fallback account set primary --token-stdin
   pbpaste | bb fallback account set fallback --token-stdin
   ```
   The two accounts must be different.
3. Select the machines to route (ids from `bb host list`; names are accepted too):
   ```sh
   bb fallback hosts add <personal machine id>
   ```
4. Turn it on and check:
   ```sh
   bb fallback enable
   bb fallback status
   ```
5. **Restart the Claude Code threads** on those machines.

`bb fallback status` while the primary is held looks like this (sample values):

```text
enabled:   true
hosts:     host_example
primary:   configured  HELD until 2026-11-30T21:20:00.000Z
fallback:  configured
active:    fallback
last used: fallback
last error: 2026-11-30T16:20:04.211Z 429 from primary; held until 2026-11-30T21:20:00.000Z
```

## Commands

| Command | |
|---|---|
| `bb fallback status [--json]` | enabled, hosts, token presence, active account, hold-until times, last error |
| `bb fallback hosts add\|remove\|list [hostId]` | the machine allowlist (`add` validates against known machines) |
| `bb fallback account set <primary\|fallback> --token-stdin` | store a token |
| `bb fallback account clear <primary\|fallback>` | remove a token |
| `bb fallback enable` / `disable` | master switch |
| `bb fallback release [primary\|fallback\|all]` | clear a hold by hand |

## Limits

- **Threads must be restarted** to pick up (or drop) the routing: provider env is
  read when a thread's provider session is constructed.
- Machines not in the allowlist are never touched.
- Selected machines must be able to reach the BB server URL their daemon is
  configured with (`BB_SERVER_URL`); BB resolves the proxy's `serverPath` against it
  on the machine. If the machine has no `BB_SERVER_URL`, BB drops the variable and
  warns in the thread, and that thread uses its local login.
- Long-lived `setup-token` tokens only: there is no OAuth refresh flow. A revoked or
  expired token surfaces as upstream `401`s.
- Only `/v1/messages`, `/v1/messages/count_tokens` and `/v1/models` are proxied
  (BB plugin routes match exact paths).
- A rate-limit error delivered *inside* a `200` stream is not detected; the next
  request will 429 normally and trigger the failover.
- A `429` is treated as a usage limit and holds the account until `retry-after` /
  the unified reset (5h if absent). A short per-minute `429` with a small
  `retry-after` therefore only holds briefly.
- The proxy sits on the path of every request from selected machines: the BB server
  is a single point of failure for them.

## Security

- The Claude tokens are plugin secrets: 0600 files in the plugin's data directory, never in kv storage, logs, CLI output or any machine's environment.
- A copy is kept in `~/.config/bb-fallback/secrets.json` on the bb server (0600, override with `BB_FALLBACK_SECRETS_FILE`) so tokens survive a plugin reinstall. Delete that file to forget them for good.
- Machines present a random hub token. A request without it gets `401`, and the check is constant-time.
- The proxy talks only to `api.anthropic.com` and forwards only an allowlist of request headers.
- Using more than one Claude account, and routing subscription tokens through a proxy, is your responsibility under Anthropic's terms for your plans.

[SECURITY.md](SECURITY.md) says what the plugin stores and how to report a problem privately.

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers the dev setup, the project layout and the rules a change has to keep. Please read the [code of conduct](CODE_OF_CONDUCT.md) first.

```sh
npm install
npm run typecheck
npm test
bb plugin build
```

Tests use a scripted fake upstream; no real Anthropic calls or tokens.

## Support the project

Claude Fallback is built and maintained in spare time. If it keeps your threads running, you can [sponsor its development on GitHub](https://github.com/sponsors/vanZeben). Stars and bug reports help too.

## License

[MIT](LICENSE.md)
