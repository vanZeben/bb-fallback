## What and why

<!-- What does this change, and what problem does it solve? Link the issue: "Fixes #123". -->

## How I checked it

- [ ] `npm test`, `npm run typecheck` and `npm run build` pass locally
- [ ] Tests added or updated (bug fixes include a test that failed before the fix)
- [ ] For proxy or failover changes: tried it against a real bb server with two accounts (describe how below), or explain why the scripted upstream in `test/` covers it

<!-- How you tried it in bb. Remove tokens, hub tokens, machine ids and anything private from pasted output. -->

## Rules kept

- [ ] No Claude token or hub token in logs, CLI output, settings output, errors or tests
- [ ] Machines outside the host allowlist still get no env contribution
- [ ] A request is only retried before any response byte reaches the client
- [ ] No new proxied path without a test and a README "Limits" update

## Changelog

- [ ] Added a line under **Unreleased** in `CHANGELOG.md` (or this change isn't user-visible)
