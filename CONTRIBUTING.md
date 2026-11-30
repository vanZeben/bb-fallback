# Contributing to Claude Fallback

Thanks for helping. The plugin is small enough to read in an afternoon: one server entry, three
modules and their tests. This guide covers the setup, the layout, the rules every change has to
keep, and how a pull request gets merged.

By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md). Report security issues
privately, as [SECURITY.md](SECURITY.md) describes, not in a public issue.

## Ways to help

- **Report a bug** with the bug template: bb version, what you did, what happened, and the
  output of `bb fallback status` (it never shows tokens). Remove tokens and machine ids from
  anything you paste.
- **Suggest a feature** with the feature template, starting from the problem rather than the
  solution.
- **Pick up an issue** labelled `good first issue` or `help wanted`, and say so in the issue
  so nobody duplicates the work.
- **Improve the docs.** If something here or in [docs/](docs/) confused you, it will confuse
  the next person too. The diagrams in `docs/assets/` are hand-written SVG: edit the file
  directly and check it renders on GitHub.

## Development setup

You need:

- Node.js 22 or later, and npm.
- bb 0.50 or later. To try a change end to end you also need two Claude accounts and a
  self-hosted machine, but the tests need none of that.

```sh
git clone https://github.com/vanZeben/bb-fallback.git
cd bb-fallback
npm ci
npm test            # vitest, against a scripted fake upstream: no real Anthropic calls
npm run typecheck   # tsc --noEmit
npm run build       # bb plugin build: dist/server.js
```

### Running it in your bb

```sh
bb plugin install .     # register this checkout (once)
bb plugin dev           # rebuild and reload on every save
bb plugin logs fallback -f
```

Leave `bb fallback enable` off, and the host allowlist empty, until you want to test: a
half-finished change then can't affect any real thread. Add only a test machine with
`bb fallback hosts add`.

## Project layout

```text
server.ts        Plugin entry: settings and secrets, the proxy routes, the env contribution, the CLI
src/
  proxy.ts       The Anthropic proxy: auth, header filtering, 429 failover and retry
  state.ts       Hold state: which account is held until when (pure functions)
  env.ts         Which machines get which env variables (pure function)
test/            vitest; helpers.ts has the scripted fake upstream
assets/icon.svg  Plugin icon
docs/            How it works, release process, diagrams
marketplace/     Store listing text and screenshots
```

## Rules every change keeps

These are the promises users rely on. A pull request that breaks one won't be merged, however
useful the rest of it is.

1. **Tokens never leak.** Claude tokens and the hub token don't appear in logs, errors, CLI or
   settings output, kv storage, test fixtures or the environment of a machine. Tests use obvious
   fake values.
2. **The allowlist is a hard line.** A machine that isn't on it gets no env contribution, whatever
   else is configured.
3. **Retry only before the first byte.** A request is replayed on the other account only while no
   response byte has reached the client. A stream that fails later is passed through as is.
4. **Pure first.** Put decisions in `src/state.ts` and `src/env.ts` as plain functions with tests;
   keep `server.ts` to wiring and I/O.
5. **No new upstream.** The proxy talks to `api.anthropic.com` and nothing else, and forwards only
   allowlisted headers.
6. **Say what isn't covered.** A new proxied path, or a new limit, goes into the README's
   "Limits" section in the same pull request.

## Pull requests

1. Fork the repository and branch from `main`.
2. Keep each pull request to one change. Large changes start as an issue, so we can agree on the
   approach first.
3. Add or update tests. Bug fixes come with a test that failed before the fix.
4. Run `npm test`, `npm run typecheck` and `npm run build` locally; CI runs the same, plus a
   production-only build and a marketplace listing dry run.
5. Add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) for anything a user would
   notice.
6. Fill in the pull request template.

The `main` branch only takes rebase merges, so the history stays linear. Write commit messages
in the imperative ("Hold the primary until the unified reset"), with a body explaining why when
it isn't obvious.

## Releases

Maintainers release by running **Prepare release** in GitHub Actions, merging the version-bump
pull request, and publishing the draft release it creates. Publishing ships the version to
bb Community marketplace users. [docs/RELEASING.md](docs/RELEASING.md) has the details.

## Questions

Ask in [GitHub Discussions](https://github.com/vanZeben/bb-fallback/discussions) or open an
issue. [SUPPORT.md](SUPPORT.md) lists where to go for what.
