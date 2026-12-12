# Roadmap

HermesHandler routes messages in browser extensions, workers and other JavaScript
runtimes. Keep the wire envelope, listener ownership, timeout defaults and
published subpaths stable for existing applications.

## Sprint 8 — Transfer ownership and two-way calls

Two cases reproduced on Node 18 and 24 with a real `MessageChannel`. Start
these three lanes in parallel. The first two cover the same transfer bug at
different layers and should land together.

1. **Router** (`src/HermesHandler.js`, `test/transfer.test.js`). A handler
   transfers a reply buffer, then an abort listener adds a second buffer
   during cleanup. Even a queued microtask can change the transfer list.
   Stop accepting `ctx.transfer()` calls when dispatch enters cleanup, before
   abort listeners run. Preserve valid transfers from handlers and middleware,
   their order and the existing error path. Cover completion and timeout.
2. **Worker verification** (`scripts/check-worker.mjs`, `test/browser/`).
   Reproduce the cleanup case with an 8-byte reply and a separate 32-byte
   buffer. Today both detach. Require the receiver to get all eight bytes,
   the sender's reply buffer to detach and the unrelated buffer to retain
   all 32 bytes. Check synchronous and queued cleanup against the packed
   Node consumer and browser workers.
3. **Two-way messaging** (`test/transports/postmessage.test.js`,
   [transport guide](TRANSPORTS.md)). Start concurrent calls on the same
   channel with identical request IDs on opposite peers. Without filtering,
   each client can mistake a request for a malformed reply. Show how to
   label both request and reply by initiator with `inbound` and `outbound`.
   Verify both results, preserve malformed-reply checks and keep the default
   protocol unchanged.

Run `corepack pnpm run verify`, the [browser checks](../CONTRIBUTING.md#browser-checks)
and the [packed consumer checks](PUBLISHING.md) on the combined changes.

## Next wave — Release readiness

After Sprint 8, review the [migration guide](MIGRATION.md) against the
[unreleased changes](../CHANGELOG.md#unreleased). Run the same candidate
archive through Node 18 and 24 and the TypeScript 5 and 7 consumer checks.
Record any upgrade blockers and the proposed release scope. Version changes
and publication each need explicit approval.

If these checks pass, pause feature work until a consumer needs a specific
addition. The API ideas below are candidates for feedback.

## Release Boundaries

- **Patch:** build and packaging fixes, declaration/runtime parity, transport error propagation, lifecycle behavior that already matches documented intent, documentation corrections, and additional tests.
- **Minor:** additive adapters, opt-in stricter types, new validation that may expose invalid existing usage, and new serving helpers.
- **Major:** wire-envelope changes, changed timeout or listener-ownership defaults, removal or renaming of exports, and stricter existing client types that reject previously accepted programs.

## Near-Term Hardening

- Keep builds and package verification OS-agnostic across Windows, macOS, and Linux.
- Keep built-package entry-point tests aligned with runtime exports, declarations, and `package.json#exports`.
- Keep Chrome runtime send failures surfaced as correlated Hermes error envelopes.
- Preserve terminal, idempotent client shutdown and single-settlement cleanup.
- Keep `MessagePort` startup covered by a real `MessageChannel` integration test.
- Keep listener ownership controls focused: `ignoreUnknown` for common multi-listener extension pages, `shouldHandle` for scoped ownership rules.
- Keep callback-style `sendResponse`, thrown `shouldHandle` predicates, and malformed wire responses covered.
- Keep direct `dispatch()` behavior deterministic for tests, non-extension runtimes, and adapters.
- Keep type-level examples compiled against the public package surface.

The client lifecycle currently needs only an explicit `open`/`closed` state and shared settlement helpers. Introduce a larger state-machine abstraction only if future lifecycle states or transitions make the linear model genuinely hard to reason about.

## Developer Experience

- Keep clearly invalid factory options and route names rejected early with precise errors, while preserving documented `timeoutMs: 0` behavior.
- Keep source comments focused on local invariants; put longer tutorials and integration guidance in the README or dedicated docs.
- Refactor the large dispatch implementation only after behavior tests lock down its semantics. Prefer small named helpers for message validation, context creation, route invocation, middleware composition, and response finalization.
- Document that local client abort stops waiting but does not remotely cancel server work unless a transport-level cancellation protocol is added.

## Type Safety

The default client accepts omitted payloads for compatibility. Applications can
opt into [strict client payload checks](TYPESCRIPT.md#require-payloads-by-route).

- Maintain coverage for both client modes through the public package entry points.
- Gather migration feedback from existing applications before considering strict payload typing as the default in a future major version.

## General JavaScript Direction

HermesHandler does not need to be Chrome-extension-only. The current core already works as a framework-agnostic router when callers use `dispatch()`.

Useful adapter targets:

- Browser extension runtime listeners.
- Web worker and service worker message events.
- Node `MessagePort`, event emitters, or lightweight RPC channels.
- Test harnesses and agent tool buses.

The core should stay transport-agnostic. Transport-specific helpers should be thin adapters around the same message envelope and handler map.

## API Ideas

- `createRuntimeListener(hermes, options)` if browser-specific behavior grows beyond `getListener()`.
- A generic `serveTransport(hermes, transport)` if multiple applications repeat the same request/reply serving lifecycle.
- Optional request validation hooks before dispatch.
- Optional error classification helpers for richer `info` metadata.
- Opt-in typed broadcast events without increasing the weight of the default client.

## Non-Goals

- No runtime dependencies for the core package.
- No framework-specific assumptions.
- No silent changes to the response envelope.
- No generalized lifecycle framework until the concrete state model requires one.
- No automatic npm publishing from routine development commits.
