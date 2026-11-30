When a long Claude Code thread hits the 5-hour or weekly usage limit, you wait or swap logins and lose your place. Claude Fallback keeps the same thread running: it sits in the request path of the machines you choose and, when your primary Claude account returns a 429, retries that request on a second account, then goes back to the primary when the limit resets. Machines you haven't selected are not touched.

## What you get

- **The same thread carries on.** The request that hit the limit is retried on your fallback account before any response reaches Claude Code, so there is no failed turn to re-send.
- **Only the machines you pick.** A host allowlist decides who is routed. A machine that isn't on it gets no environment changes and keeps its local `claude` login. It works with self-hosted machines whose Claude Code threads can reach your bb server.
- **Back on the primary by itself.** The primary is held until the reset time in Anthropic's response headers (`retry-after`, else the unified rate-limit reset, else five hours). While it is held, traffic goes to the fallback; when the hold ends, it returns to the primary. Holds survive a server restart.
- **Tokens stay on the server.** Both accounts use long-lived tokens from `claude setup-token`, stored as bb plugin secrets. The machines only hold a random hub token that works only against your bb server. Tokens never appear in settings output, logs or CLI responses.
- **Easy to check.** `bb fallback status` shows whether routing is on, which machines are routed, which account is active, any holds and the last error.

## How it works

The plugin runs an Anthropic Messages proxy inside your bb server, covering `/v1/messages`, `/v1/messages/count_tokens` and `/v1/models`, streaming included. For Claude Code threads on machines in the allowlist it contributes `ANTHROPIC_BASE_URL` (your bb server's proxy path) and `ANTHROPIC_AUTH_TOKEN` (the hub token), plus two flags that keep tool search and the native context window working behind a custom base URL.

Each request goes to the primary account first. A `429` holds the primary until its reset time, and the same request is retried once on the fallback account. If both accounts are limited, the 429 is passed back. A request is only retried before any response byte has reached Claude Code.

## Agents and the CLI

There is no app UI: everything is the `bb fallback` command, so you and your agents can set it up and inspect it from a terminal.

```sh
bb fallback account set primary --token-stdin     # token piped in from stdin
bb fallback account set fallback --token-stdin
bb fallback hosts add <machine id>                # which machines are routed
bb fallback enable
bb fallback status [--json]                       # active account, holds, last error
bb fallback release [primary|fallback|all]        # clear a hold by hand
```

`bb fallback disable`, `bb fallback hosts remove|list` and `bb fallback account clear` complete the set.

## Requirements

- bb 0.50 or later and at least one self-hosted machine to route.
- Two different Claude accounts, each with a token from `claude setup-token`.
- Restart the Claude Code threads on the selected machines after enabling, so they pick up the routing.

Known limits: only the three endpoints above are proxied; a rate-limit error that arrives inside a stream that has already started with a 200 is not caught (the next request fails over normally); and the bb server is in the request path of the selected machines, so it is a single point of failure for them. Using more than one Claude account is your responsibility under Anthropic's terms for your plans.
