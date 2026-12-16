# CHANGELOG — `hermes-handler`

What changed for people using the package, per release. Entries before 1.1.0 were reconstructed from git history.

## 1.4.0

See the [upgrade guide from 1.3.1](docs/MIGRATION.md) for examples.

### New in TypeScript

- Opt into per-route payload checks and normalized result inference with `createHermesClient<StrictRoutes<typeof handlers>, "strict">(transport)`. Existing clients keep their current types.

### Behaviour changes

- Chrome requests with a `tabId` now fail if `tabs.sendMessage` is unavailable. They previously went to `runtime.sendMessage` instead.
- Chrome replies with a missing or incorrect request ID now fail the original call. Direct replies to fire-and-forget sends no longer trigger subscribers.
- Broadcasts skip handlers removed during delivery and stop on `close()`. New or re-added subscriptions start with the next broadcast.
- `registerMany()` leaves existing routes unchanged when any entry fails validation.
- `ctx.transfer()` ignores calls once dispatch cleanup begins, so an abort listener can no longer detach an unrelated buffer with the reply.

### Fixes

- Pending calls now resolve with `info.closed` even if transport cleanup aborts them during `close()`.
- Clients using `postMessageTransport(self)` inside a Web Worker can send requests and transfer buffers to the main thread.
- `servePostMessage` tries to return a correlated error when a reply cannot be cloned or transferred.
- The Chrome transport can subscribe again after listener setup or teardown fails, without delivering messages to a failed subscriber.
- Chrome requests report send failures even when the rejection reason cannot be converted to text.
- Response normalization reads each handler result field once, so getters that return a value only on the first read work reliably.

## 1.3.1 — 2026-12-13

- Closing a client during request setup stops the send and settles the request even when timeouts are disabled.

## 1.3.0 — 2026-11-21

- **Behaviour change:** `defineBoundary` now throws when a `from` entry or `trusted` is not `'any'`, `'page'`, `'extension'` or `'extension:<name>'` (name: letters, digits, `_`, `-`, `.`), naming each bad entry. Such rows, for example `from: 'pages'`, never matched a sender before; `trusted: 'any'` never trusted anyone and is now refused too.
- New `pages` option on `defineBoundary` (page names, or the `classifySender` pages map): every `'extension:<name>'` in `from` or `trusted` must name a listed page.
- `defineBoundary` accepts `rules` as a function returning the table, so an unused boundary with computed keys can be tree-shaken. This is now the recommended form; the object form still works.
- `createGuard` also returns `classify`, the classifier it was given.
- `createGuard` is typed by its gate's refusal, so `check(...).error` type-checks without a cast. A gate must now be typed to return `null`, `undefined` or an object with `ok: false`; TypeScript rejects other gate return types, which already threw at runtime.

## 1.2.0 — 2026-11-21

- New `hermes-handler/guard` subpath with `defineBoundary`, `classifySender` and `createGuard`: declare the message names a listener accepts and which senders may send each one.
- `defineBoundary(...).pair(handlers)` checks handlers against the declared names at start-up and applies each rule's `timeoutMs`.
- Guard refusals are `{ ok: false, error, info: { code, type } }` with `code` `UNKNOWN_TYPE` or `SENDER_REFUSED`; the guard reads no payload and logs nothing.
- A guard `gate` allows a message with `null` or `undefined`, or answers with a refusal that has `ok: false`. Other return values throw.
- `client.close()` ignores replies and broadcasts emitted during transport teardown.
- The router keeps error responses deterministic even if a custom `onError` hook or logger throws. A runtime listener declines a message when its `shouldHandle` predicate throws.
- Client dispatches resolve with a correlated error when a transport send throws or rejects. Malformed replies for pending requests resolve with an error envelope.
- `servePostMessage` correlates dispatch failures, preserves transfer lists when adding a request ID, and consumes fire-and-forget dispatch rejections. Failed `MessagePort` startup rolls back the listener on both sides.
- `RoutesOf` derives client routes from a router, and the client subpath supports the same generic route inference as the package root.

## 1.1.1 — 2026-11-02

- `createHermesClient` is exported from the package root, matching the type declarations.
- `client.close()` is final: pending dispatches resolve right away with a closed-client error instead of waiting for their timeout, and later dispatches return that error without touching the transport.
- A failing `idGen`, an empty id or a duplicate `requestId` resolves the dispatch with an error instead of throwing or mixing up replies.
- The Chrome runtime transport reports send failures as error responses instead of leaving the client to time out, and detaches its listener when the last subscriber leaves.
- The postMessage transport and `servePostMessage` call `start()` on a MessagePort, so replies arrive on real ports.

Behavior change: dispatches pending at `close()` used to resolve with their timeout error, or never when the timeout was disabled.

## 1.1.0 — 2026-06-12

- Transferables in both directions: `dispatch({ transfer })` passes a transfer list to the transport, and handlers return their own with `ctx.transfer(...)`. `getTransferList` and `setTransferList` are exported.
- `servePostMessage(hermes, endpoint, opts?)` serves a HermesHandler from a Web Worker, MessagePort or Window.
- Fix: replies from real Workers, whose `event.source` is `null`, are accepted.

## 1.0.3 — 2026-05-21

- Envelope `info` and success shorthand are normalized more consistently.

## 1.0.2 — 2026-05-20

- Fix: importing the client no longer bundles the whole envelope module.

## 1.0.1 — 2026-05-20

- Documented the handler return contract.

## 1.0.0 — 2026-05-20

- End-to-end TypeScript inference from the handler map to the client.

## 0.2.0 — 2026-05-20

- Middleware: `.use(fn)`.

## 0.1.0 — 2026-05-20

- `.on()` for broadcasts the server starts.

## 0.0.8 — 2026-05-20

- Transport adapters for postMessage, Chrome runtime and BroadcastChannel.

## 0.0.7 — 2026-05-20

- Per-handler config blocks, such as a per-handler `timeoutMs`.

## 0.0.6 — 2026-05-20

- Responses echo the request's `requestId`.

## 0.0.5 — 2026-05-20

- `hermes-handler/client` subpath.
- Relicensed to AGPL-3.0 with WATT3D Additional Terms.

## 0.0.4 — 2026-05-12

- Listener ownership controls.

## 0.0.3 — 2026-02-17

- Clearer response envelope types and normalization.

## 0.0.2 — 2026-02-13

- More exported types.

## 0.0.1 — 2026-02-13

- First release: `HermesHandler`.
