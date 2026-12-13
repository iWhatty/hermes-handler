# Roadmap

HermesHandler routes messages in browser extensions, workers and other JavaScript
runtimes. Keep the wire envelope, listener ownership, timeout defaults and
published subpaths stable for existing applications.

## Release readiness

The next release is a **proposed minor update** after 1.3.1. It adds opt-in
strict client types and includes fixes for Chrome reply handling, broadcast
delivery, shutdown and worker transfers. The wire envelope, listener defaults
and permissive client types stay the same. Review the [migration guide](MIGRATION.md)
and [unreleased changes](../CHANGELOG.md#unreleased) before upgrading.

- Dispatch stops accepting `ctx.transfer()` calls before abort listeners run.
  Keep checking that only the intended buffer moves in Node and browser workers.
- Peers that both initiate calls need [direction labels](TRANSPORTS.md#two-way-calls-on-one-messageport)
  or separate ports when their request IDs can overlap. The adapter does
  not infer direction from the payload.
- Before publishing, confirm the version and follow the [release checklist](PUBLISHING.md)
  on a freshly built, versioned archive. Repeat consumer checks on Node 18
  and 24 with TypeScript 5 and 7. Publication requires explicit approval.

Hold further API additions until there is a concrete consumer use case.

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
