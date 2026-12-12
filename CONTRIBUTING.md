# Contributing to HermesHandler

Thanks for helping improve HermesHandler. The project is a small public npm package used by existing applications, so contributions should stay focused, compatible, and easy to verify.

## Start here

- Read [ARCHITECTURE.md](ARCHITECTURE.md) for the runtime map, invariants, and safe refactor seams.
- Read [docs/ROADMAP.md](docs/ROADMAP.md) for planned work and compatibility boundaries.
- Read [docs/CODEX_WINDOWS.md](docs/CODEX_WINDOWS.md) when developing on Windows.
- Read [docs/PUBLISHING.md](docs/PUBLISHING.md) only for release-related work.

## Development setup

Use Node.js 24 for development and the pnpm version pinned in `package.json`
through Corepack. ESLint 10 requires Node.js `^20.19.0 || ^22.13.0 || >=24`.
The published package still supports Node.js 18 and newer.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm run verify
```

`verify` runs the test suite, builds and checks the package exports, checks the
JavaScript and TypeScript examples, validates local documentation links, runs
lint, and finishes with a package dry run. The existing `test`, `lint`, and
`build` commands remain useful for focused iteration.

To inspect the package contents on their own:

```sh
corepack pnpm pack --dry-run
```

`dist/` is generated output. Do not edit or commit it.

Both `test:package` and `check:packed` exercise a real Node worker through
a transferred MessagePort. To repeat just that check after building, run
`node scripts/check-worker.mjs`.

## Performance checks

Run `corepack pnpm run check:bundles` to build browser ESM bundles through
the public package exports. It reports minified and gzipped sizes. The
same check runs in `verify` and fails if esbuild retains router or transport
code in a client-only import, or server transfer code in the postMessage
client adapter. Sizes are for comparison and may vary with tooling.

Run `corepack pnpm run bench` to rebuild the package and measure direct
dispatch with and without signal access, middleware, diagnostics, in-memory client round trips with 1 or 32
requests in flight, and broadcasts to eight listeners on one client. Each
median covers 11 batches after three warmups. The script divides elapsed
time by completed requests or individual listener deliveries, so the
concurrent figure measures throughput. Each batch checks payloads and
delivery order. Compare revisions on the same machine and Node
version with other work paused. These measurements are local observations and
do not gate `verify`.

## Browser checks

For changes to messaging or transfers, run the browser smoke test separately.
It builds the package and checks MessageChannel and module Worker messaging,
including requests initiated inside the Worker, buffer transfers, local aborts,
broadcasts and shutdown. A temporary HTTP server on `127.0.0.1` serves the
fixtures and built modules. The default `verify` command needs no browser.

Install the Chromium binary once, then run the test.

```sh
corepack pnpm exec playwright-core install chromium
corepack pnpm run test:browser
```

To use an existing Chromium or Edge installation, set `HERMES_BROWSER` to the
absolute path of its executable and skip the Chromium download. For the full
matrix, install the other engines and name them on the command line.

```sh
corepack pnpm exec playwright-core install firefox webkit
corepack pnpm run test:browser chromium firefox webkit
```

For Chrome runtime changes, run the Manifest V3 check with the Playwright
Chromium installation. It creates a temporary extension and profile, sends a
message from a content script to the worker and back to the tab, and checks
listener ownership and the missing tabs API. Leave `HERMES_BROWSER` unset
unless your executable supports loading unpacked extensions.

```sh
corepack pnpm run test:extension
```

## Contribution expectations

- Keep the runtime dependency-free unless maintainers explicitly approve a dependency.
- Preserve the canonical `{ ok, result, error, info, requestId }` envelope.
- Preserve listener ownership and timeout defaults unless a major-version plan says otherwise.
- Keep direct `dispatch()` deterministic.
- Add focused behavioral tests for source changes.
- Add type tests for public generic or declaration changes.
- Add built-package checks for exports or package-layout changes.
- Prefer small named helpers over generalized frameworks.
- Update documentation when public behavior or contributor workflow changes.

## Compatibility and releases

Treat runtime behavior and TypeScript acceptance as public API:

- Patch changes may fix builds, packaging, transport failures, documented lifecycle behavior, and test gaps.
- Minor changes may add APIs, adapters, opt-in stricter types, or validation.
- Major changes are required for removed exports, changed envelopes/defaults, or stricter existing type contracts.

Do not bump the version, tag, publish, or change release status unless explicitly requested by a maintainer.

## Pull requests

Keep pull requests focused and explain:

1. the user or developer problem;
2. the compatibility impact;
3. the tests that prove the behavior; and
4. any follow-up deliberately left out of scope.

GitHub Actions is disabled. Include the local `verify` result, operating
system and Node.js version in the pull request. To check the runtime baseline,
build with the development toolchain, then run both export checks on Node.js
18 against the same `dist/` directory.

```sh
node scripts/check-package-exports.mjs
node scripts/check-public-exports.mjs
```

## Reporting security issues

Do not open a public issue for a suspected vulnerability. Follow [SECURITY.md](SECURITY.md) instead.
