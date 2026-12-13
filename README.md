# hermes-handler

[![npm](https://badgen.net/npm/v/hermes-handler)](https://www.npmjs.com/package/hermes-handler)
[![downloads](https://badgen.net/npm/dm/hermes-handler)](https://www.npmjs.com/package/hermes-handler)
[![bundle size](https://deno.bundlejs.com/?q=hermes-handler&badge)](https://bundlejs.com/?q=hermes-handler)
[![license: source-available](https://badgen.net/static/license/source-available/blue)](https://github.com/iWhatty/hermes-handler/blob/main/LICENSE)
[![stars](https://badgen.net/github/stars/iWhatty/hermes-handler)](https://github.com/iWhatty/hermes-handler)
[![types](https://badgen.net/npm/types/hermes-handler)](https://www.npmjs.com/package/hermes-handler)

Lightweight, framework-agnostic message router for browser extensions and event-driven systems. Strict response envelope, built-in timeouts, cooperative cancellation, and a tiny client subpath for size-sensitive bundles.

## Features

- Deterministic message routing via `type`
- Strict response envelope: `{ ok:true, result?, info? } | { ok:false, error, info? }`
- Built-in timeout handling
- Cooperative cancellation via `AbortSignal`
- Immutable (shallow-frozen) responses
- LLM-friendly deterministic contract
- Framework-agnostic (no runtime dependencies)
- Type-safe via generated `.d.ts`
- Client-side helper via `hermes-handler/client` subpath. Speaks the same wire envelope without bringing the router class into size-sensitive bundles.
- Zero-copy worker RPC: `transfer` on requests, `ctx.transfer(...)` on responses, and `servePostMessage(hermes, self)` to serve a router from a Web Worker — Transferables move instead of being structured-cloned.

---

## Install

```sh
pnpm add hermes-handler
```

---

## Quick start

```js
import { HermesHandler } from "hermes-handler";

const handlers = {
  ping: () => ({ ok: true, result: "pong" }),

  greet: (msg) => {
    return { ok: true, result: `Hello ${msg.payload.name}` };
  }
};

const hermes = new HermesHandler(handlers);

const res = await hermes.dispatch({ type: "ping" });

if (res.ok) {
  console.log(res.result); // "pong"
}
```

---

## API

### `new HermesHandler(initialHandlers?, options?)`

**initialHandlers**
`Record<string, HermesHandlerFn>`

**options**

- `timeoutMs?: number`
- `onUnknown?: (msg, ctx) => HermesResponse`
- `onError?: (err, msg, ctx) => HermesResponse`
- `ignoreUnknown?: boolean`
- `shouldHandle?: (msg, sender) => boolean`
- `logger?: HermesLogger | null`

### `.register(type, fn)`

Register or overwrite a handler.

### `.registerMany(map)`

Register multiple handlers at once. If any entry fails validation, the router
keeps its previous routes and handlers.

### `.unregister(type)`

Remove a handler.

### `.has(type)`

Check if a handler exists.

### `.getListener()`

Returns a runtime-compatible message listener.

### `.dispatch(msg, sender?)`

Dispatch a message manually (useful for testing or non-extension environments).

### `.types()`

List registered message types (registration order).

### Response envelope

All wire responses follow a strict envelope. Handler returns may use ergonomic shorthand, but Hermes normalizes every settled response before it leaves the router. Payload belongs under `result`, diagnostics belong under `info`, failures belong under `error`, and `requestId` is echoed from the request unless the handler provides one.

**Success**

```js
{ ok: true, result: any, info?: any }
```

**Error**

```js
{ ok: false, error: string, info?: any }
```

Primitive and non-envelope return values are automatically normalized:

```js
return "hello";
// -> { ok: true, result: "hello" }

return { sourceCandidates };
// -> { ok: true, result: { sourceCandidates } }
```

Success envelopes with an explicit `result` keep that result as the primary payload. Extra top-level fields are treated as diagnostics and moved into `info`:

```js
return { ok: true, result: { sourceCandidates }, diagnostics, warnings };
// -> { ok: true, result: { sourceCandidates }, info: { diagnostics, warnings } }
```

Success envelopes without an explicit `result` treat non-canonical top-level fields as the primary payload:

```js
return { ok: true, sourceCandidates };
// -> { ok: true, result: { sourceCandidates } }

return { ok: true, sourceCandidates, info: { timingMs: 12 } };
// -> { ok: true, result: { sourceCandidates }, info: { timingMs: 12 } }

return { ok: true, error: "not actually failed" };
// -> { ok: true, info: { error: "not actually failed" } }
```

Fields reserved for the opposite branch, such as `error` on `ok:true`, are treated as diagnostics instead of success payload.

Error envelopes stay strict: `ok:false` must include a string `error`. Canonical `info` is preserved as `info`. Extra fields on errors are moved into `info`; if the handler also provided `info`, Hermes preserves it under `info.handlerInfo` when combining it with those extras. Malformed envelopes are coerced into valid error responses.

### Handler return contract

Every handler MUST settle the response by one of:

1. **Return a value.** Primitives → `{ ok: true, result: value }`. Full envelopes (`{ ok, result?, error? }`) are normalized into canonical wire envelopes. Promises are awaited.
2. **Call `ctx.send(payload)`.** Sync or async, before the handler's returned Promise settles. Subsequent `ctx.send` calls are ignored (idempotent).

Returning `undefined` WITHOUT calling `ctx.send` settles the dispatch with `{ ok: false, error: "Handler ${type} returned no response" }` — this is treated as a handler bug, not a valid envelope.

```js
// ✅ return-value style
{ ping: () => 'pong' }

// ✅ full-envelope return
{ ping: () => ({ ok: true, result: 'pong' }) }

// ✅ ctx.send style (sync)
{ ping: (_msg, ctx) => { ctx.send('pong'); } }

// ✅ ctx.send style (async)
{ slow: async (_msg, ctx) => {
    const data = await fetchSomething();
    ctx.send({ ok: true, result: data });
  } }

// ❌ returns undefined, never sends — settles with "returned no response" error
{ bad: () => { doSideEffect(); } }
```

If both ctx.send and a return value are present, ctx.send wins (it settles first).

---

## Notes

### Browser extension usage

Attach hermes-handler to a runtime listener:

```js
browser.runtime.onMessage.addListener(
  hermes.getListener()
);
```

Both styles are supported:

- Promise-returning listeners (MV3 / Firefox / polyfill)
- Callback-style `sendResponse + return true`

#### Ignoring messages owned by other listeners

Browser extensions can have multiple `runtime.onMessage` listeners alive at the same time. By default, hermes-handler preserves its original behavior and responds to unknown message types with an error envelope.

If a listener should only claim messages it knows how to handle, enable `ignoreUnknown`:

```js
const hermes = new HermesHandler(handlers, {
  ignoreUnknown: true
});
```

When `ignoreUnknown` is enabled, `getListener()` returns `false` for runtime messages whose `type` is missing or not registered. That lets another listener handle the message instead of racing it with an unknown-message response.

For scoped extension pages or richer ownership rules, provide `shouldHandle`:

```js
const hermes = new HermesHandler(handlers, {
  shouldHandle: (msg) => msg?.scope === "popup" || hermes.has(msg?.type)
});
```

When `shouldHandle` is provided, it is the runtime listener ownership predicate. If it returns `true`, hermes-handler uses normal dispatch behavior. If it returns `false`, the listener returns `false` without sending a response.

### Guard: message boundaries and sender checks

`hermes-handler/guard` declares which message names a listener accepts and who may send each one. It does not import `HermesHandler`; it produces a handler map and a middleware that `HermesHandler` accepts, and a plain `check` for listeners that do not use it.

```js
import { HermesHandler } from "hermes-handler";
import { defineBoundary, classifySender, createGuard } from "hermes-handler/guard";

const MSG = Object.freeze({ SAVE: "settings:save", PING: "ping" });

const PAGES = { popup: "/popup.html" };

const WORKER = /* @__PURE__ */ defineBoundary("worker", MSG, {
  rules: () => ({
    [MSG.SAVE]: { from: ["extension:popup", "page"], timeoutMs: 2000 },
    [MSG.PING]: {},                              // from defaults to "any"
  }),
  pages: PAGES,                                  // every extension:<name> must be listed here
});

const guard = createGuard(WORKER, (sender) =>
  classifySender(sender, { origin: chrome.runtime.getURL(""), pages: PAGES }));

const hermes = new HermesHandler(
  WORKER.pair({ [MSG.SAVE]: save, [MSG.PING]: () => "pong" }),
  { shouldHandle: WORKER.owns },
);
hermes.use(guard.middleware);
chrome.runtime.onMessage.addListener(hermes.getListener());
```

With `shouldHandle: WORKER.owns`, the listener leaves undeclared message types
for other listeners. Direct `dispatch()` calls still run the guard and receive
an `UNKNOWN_TYPE` refusal for an undeclared type.

- Pass `rules` as a function returning the table, as above. Bundlers keep an object with computed keys such as `[MSG.SAVE]` even when the boundary is unused, because reading `MSG.SAVE` might have side effects; the function form lets them drop it. A plain object still works.
- `defineBoundary` throws at start-up on duplicate or empty names and when `rules` does not have exactly one row per name. `pair()` throws when a handler is missing or undeclared, and turns a rule's `timeoutMs` into a `{ handler, timeoutMs }` entry. `owns` fits the `shouldHandle` option.
- Every `from` entry and `trusted` must be `'any'`, `'page'`, `'extension'` or `'extension:<name>'`, where `<name>` is letters, digits, `_`, `-` or `.`. `defineBoundary` throws on anything else, such as `'pages'` or `'extension:popup:main'`, naming each bad entry and its message. `trusted: 'any'` is refused. With the optional `pages` option (page names, or the same `{ name: path }` map you pass to `classifySender`), every `'extension:<name>'` must name a listed page, which catches typos such as `'extension:popups'`.
- `classifySender` returns `'extension'`, `'extension:<page>'`, `'page'` or `null`. `id` is optional: the origin already identifies your extension, and leaving `id` out avoids refusing your own pages if a browser reports `sender.id` differently from `runtime.id`. `from: 'extension'` also accepts named pages; a `null` kind is always refused. `trusted: 'extension'` lets your own pages, named or not, send every message; it is off by default.
- Refusals are `{ ok: false, error, info: { code, type } }` with `code` `UNKNOWN_TYPE` or `SENDER_REFUSED`. An optional `gate(rule, info)` runs after both checks. It can return `null` or `undefined` to allow the message, or its own refusal with `ok: false`. Other return values throw. Put a gate refusal's code in `info` when it goes through the middleware, because `HermesHandler` moves other keys there and logs a warning.
- The guard never reads `msg.payload` and logs nothing.

Without `HermesHandler`, use `owns` and `check` in a plain listener. A refusal is an envelope, not an `Error`: read `refusal.error`, not `.message`. `guard.classify(sender)` is the classifier you passed in, for handlers that need to know whether the sender is, say, the popup.

```js
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!WORKER.owns(message)) return false;       // not ours: let other listeners answer
  const refusal = guard.check(message.type, sender, message);
  if (refusal) {
    sendResponse({ ...refusal, requestId: message.requestId });
    return false;
  }
  // ... handle message; guard.classify(sender) === "extension:popup" for the popup
});
```

### Half-and-half: server router + tiny client

hermes-handler has two natural sides:

- **Server side.** Runs the handlers. You want the full `HermesHandler` class here (routing, normalization, per-handler timeout, AbortSignal plumbing).
- **Client side.** Sends a request and parses the envelope using the client helper.

For size-sensitive contexts (page-world bundles, popups, child processes), import the client subpath instead of the class:

```js
// Client running in an iframe
import { createHermesClient } from "hermes-handler/client";

const PARENT_ORIGIN = "https://parent.example";
const dispatch = createHermesClient({
  send: (msg) => window.parent.postMessage(msg, PARENT_ORIGIN),
  subscribe: (handler) => {
    const listener = (event) => {
      if (event.origin !== PARENT_ORIGIN || event.source !== window.parent) return;
      handler(event.data);
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  },
  defaultTimeoutMs: 8000,
});

const res = await dispatch({ type: "profile.read", payload: { userId: "user-123" } });
if (res.ok) console.log(res.result);
else        console.warn(res.error, res.info);
dispatch.close();
```

`createHermesClient` handles `requestId` correlation, per-call timeout, `AbortSignal`, and envelope normalization. The wire shape is the contract; the client is one implementation of it. Half-and-half is fine and often correct.

`createHermesClient` defaults to a 5000 ms timeout. `defaultTimeoutMs` sets the client default; each dispatch can override it with `timeoutMs`. Non-positive or non-finite values disable the client timeout. A timeout or `AbortSignal` settles the local request; it does not cancel the remote handler. The client has no logger option.

TypeScript users can [require payloads by route](docs/TYPESCRIPT.md#require-payloads-by-route)
with `createHermesClient<StrictRoutes<typeof handlers>, "strict">(transport)`.
Existing clients still accept omitted payloads.

When upgrading, see the [migration guide](https://github.com/iWhatty/hermes-handler/blob/main/docs/MIGRATION.md)
for Chrome tab targeting, client lifecycle, and strict route typing.

Try the [MessageChannel sample](examples/transports/README.md#run-the-messagechannel-sample)
to see how a server can finish work after the caller aborts.

`idGen` must return a non-empty string unique among pending requests. Throws, empty IDs, and duplicate pending IDs resolve with error envelopes without sending. `close()` unsubscribes once, settles pending requests with a closed-client error, and prevents future sends and broadcasts.

Use `const unsubscribe = dispatch.on("notice", handler)` for broadcasts. Each
subscription runs at most once per broadcast. Removing a subscription skips
its turn, and adding it again takes effect on the next broadcast. Calling
`close()` inside a handler stops delivery to the remaining subscribers.

### Workers + zero-copy transferables

The classic worker-RPC pattern — main thread sends a large binary payload
(ImageData, audio buffer, ArrayBuffer), worker computes, sends a large
result back — needs **Transferables** to avoid structured-cloning
megabytes in both directions. Three pieces cover it end to end:

```js
// ---- worker.js (module worker) ----
import { HermesHandler } from "hermes-handler";
import { servePostMessage } from "hermes-handler/transports/postmessage";

const hermes = new HermesHandler({
  invert: { timeoutMs: 0, handler: (msg, ctx) => {   // 0 = no budget; heavy compute
    const out = invertPixels(msg.payload);            // { width, height, data: ArrayBuffer }
    ctx.transfer(out.data);                           // MOVE the buffer back, don't clone
    return { ok: true, result: out };
  } },
});
servePostMessage(hermes, self);

// ---- main.js ----
import { createHermesClient } from "hermes-handler/client";
import { postMessageTransport } from "hermes-handler/transports/postmessage";

const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
const dispatch = createHermesClient(postMessageTransport(worker));

const buf = imageData.data.slice().buffer;            // copy once, then MOVE
const res = await dispatch({
  type: "invert",
  payload: { width, height, data: buf },
  transfer: [buf],                                    // request buffer moves to the worker
  timeoutMs: 0,
});
```

Mechanics:

- **Requests**: `dispatch({ ..., transfer: [...] })` forwards the list as
  the transport's second `send` argument. After the send, transferred
  buffers are neutered on the sending side — copy first if you still need
  them (the snippet's `.slice()`).
- **Responses**: handlers call `ctx.transfer(...)`; the list rides
  *outside* the frozen envelope (WeakMap keyed by envelope identity, so
  the wire payload is byte-identical for consumers that ignore it).
  `servePostMessage` reads it automatically; hand-rolled glue can use
  `getTransferList(envelope)` from the root export. Declare transfers in
  the handler or middleware before dispatch finishes. Calls from cleanup
  abort listeners or later work are ignored.
- **Transports that can't transfer** (`chrome-runtime`,
  `broadcast-channel`) ignore the list — payloads still arrive, via
  copy. No behavioural fork in your code.

`servePostMessage(hermes, endpoint, opts?)` is the router-side mirror of
`postMessageTransport`: same `inbound`/`outbound` discriminators, same
`filter`, plus fire-and-forget semantics for messages without a
`requestId`. It returns an unsubscribe function.

For requests initiated inside a dedicated Web Worker, use
`postMessageTransport(self)` there and `servePostMessage(hermes, worker)` on
the page. When the page owns the client, call `dispatch.close()` before
`worker.terminate()` to settle pending requests even with timeouts disabled.
See the [browser Worker example](examples/transports/README.md#run-the-browser-worker-example)
and [Node worker setup](docs/TRANSPORTS.md#node-worker-threads).

### Timeouts

Handlers can be time-limited:

```js
const hermes = new HermesHandler(handlers, {
  timeoutMs: 7000
});
```

If exceeded, hermes-handler returns:

```js
{ ok: false, error: "Handler <type> timed out (7000 ms)" }
```

Pick a timeout longer than the longest legitimate handler. If any handler awaits a `fetch()` or other network call, match or exceed that call's own timeout. Use `timeoutMs: 0` to wait for completion without a timeout; a response is still expected. The router default is 5000 ms. Per-handler `{ handler, timeoutMs }` overrides it and requires a non-negative finite number; `0` disables that handler's timeout. At the router option level, non-positive or non-finite numbers disable the timeout.

### Cooperative cancellation

Handlers and middleware share one `ctx.signal` per dispatch when
`AbortController` is available. Hermes creates it on first access and aborts
it when dispatch finishes, including after a timeout. A handler that first
reads the signal after dispatch has finished sees `aborted === true`.

```js
async function longTask(msg, ctx) {
  if (ctx.signal?.aborted) {
    return { ok: false, error: "Cancelled" };
  }

  ctx.signal?.addEventListener("abort", () => {
    console.log("Dispatch finished");
  });
}
```

### Logging

hermes-handler emits warnings and errors through a configurable logger. By default, it uses the global `console`. You can disable logging entirely or provide a custom logger implementation.

**Disable logging**

```js
const hermes = new HermesHandler(handlers, {
  logger: null
});
```

**Custom logger**

```js
const hermes = new HermesHandler(handlers, {
  logger: {
    warn: (...args) => myLogger.warn(...args),
    error: (...args) => myLogger.error(...args)
  }
});
```

**HermesLogger shape**

```ts
interface HermesLogger {
  info?(message?: any, ...optionalParams: any[]): void;
  warn?(message?: any, ...optionalParams: any[]): void;
  error?(message?: any, ...optionalParams: any[]): void;
}
```

The router calls `warn` and `error` when needed; methods are optional. The logger is a constructor option and is not exposed on `ctx`. If `logger` is `null`, the router emits no logs of its own.

### Design goals

hermes-handler enforces a predictable and deterministic runtime contract. By standardizing request/response handling and isolating message dispatch logic, it simplifies reasoning about complex systems, particularly those involving automation, background scripts, or LLM-driven tool execution. The core remains intentionally minimal, dependency-free, and portable.

### Project docs

- [Architecture and compatibility invariants](ARCHITECTURE.md)
- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)
- [Transport guide](docs/TRANSPORTS.md)
- [TypeScript guide](docs/TYPESCRIPT.md)
- [Examples](examples/README.md)
- [Codex/Windows tooling jank log](docs/CODEX_JANK_LOG.md)
- [Publishing checklist](docs/PUBLISHING.md)
- [Roadmap and API direction](docs/ROADMAP.md)

---

## License

Source-available under the WATT3D Source License (AGPL-3.0 with Additional Terms).
See [LICENSE](https://github.com/iWhatty/hermes-handler/blob/main/LICENSE) and
[ADDITIONAL_TERMS.md](https://github.com/iWhatty/hermes-handler/blob/main/ADDITIONAL_TERMS.md)
for the full terms. © WATT3D.
