# Changelog

All notable changes to Claude Fallback are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0]

### Added

- An Anthropic Messages proxy inside the bb server (`POST /v1/messages`, `POST /v1/messages/count_tokens`, `GET /v1/models`, including streaming), authenticated by a per-plugin hub token.
- Per-machine routing: Claude Code threads on machines in the host allowlist get `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (the hub token), `ENABLE_TOOL_SEARCH` and `_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL` contributed to their environment. Machines not on the list get nothing and keep their local `claude` login.
- Failover: requests go to the primary account. On a `429` the primary is held until the reset time from `retry-after`, else `anthropic-ratelimit-unified-reset`, else five hours, and the same request is retried once on the fallback account. Traffic returns to the primary when the hold ends. Holds survive a server restart.
- Two accounts, `primary` and `fallback`, each a long-lived token from `claude setup-token`, stored as bb plugin secrets and never shown in settings output, logs or CLI responses.
- `bb fallback status|enable|disable|hosts add|hosts remove|hosts list|account set|account clear|release`.
