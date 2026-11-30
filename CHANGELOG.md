# Changelog

All notable changes to Claude Fallback are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## Unreleased

- Tokens survive reinstalls. Secrets are mirrored to `~/.config/bb-fallback/secrets.json` (0600; override with `BB_FALLBACK_SECRETS_FILE`) on the bb server and restored on start if bb dropped them, so a remove + reinstall no longer means re-entering both tokens. Clearing a token clears it from the mirror too.
- Keep claude.ai connectors on routed machines. The hub token now goes in an `x-fallback-hub` header (`ANTHROPIC_CUSTOM_HEADERS`) instead of `ANTHROPIC_AUTH_TOKEN`, which Claude Code treats as an auth source and which switched off every claude.ai connector (Drive, Gmail, ElevenLabs). The machine's own claude.ai login is never forwarded upstream. `bb fallback connectors off` restores the old behaviour.

## [Unreleased]

### Fixed

- When both accounts are limited, the `429` returned to Claude Code now carries the earliest hold-until across the two accounts (`retry-after`, `anthropic-ratelimit-unified-reset`, and the `-5h-` status/reset), so BB's provider retry fires when the first account is usable again instead of at the last account's later reset. When both holds are already active the proxy answers locally without a doomed upstream request. Status and `lastError` report that both accounts are limited and when the earliest frees up.

## [0.1.0]

### Added

- An Anthropic Messages proxy inside the bb server (`POST /v1/messages`, `POST /v1/messages/count_tokens`, `GET /v1/models`, including streaming), authenticated by a per-plugin hub token.
- Per-machine routing: Claude Code threads on machines in the host allowlist get `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (the hub token), `ENABLE_TOOL_SEARCH` and `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL` contributed to their environment. Machines not on the list get nothing and keep their local `claude` login.
- Failover: requests go to the primary account. On a `429` the primary is held until the reset time from `retry-after`, else `anthropic-ratelimit-unified-reset`, else five hours, and the same request is retried once on the fallback account. Traffic returns to the primary when the hold ends. Holds survive a server restart.
- Two accounts, `primary` and `fallback`, each a long-lived token from `claude setup-token`, stored as bb plugin secrets and never shown in settings output, logs or CLI responses.
- `bb fallback status|enable|disable|hosts add|hosts remove|hosts list|account set|account clear|release`.
