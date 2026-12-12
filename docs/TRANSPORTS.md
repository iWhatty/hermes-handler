# Transport Guide

HermesHandler keeps routing separate from delivery. `createHermesClient()` only needs a transport with `send(message, transfer?)` and `subscribe(handler)`, while the router owns request handling on the other side.

## Choose an adapter

| Adapter | Use it for | Router side |
| --- | --- | --- |
| `postMessageTransport` | Workers and `MessagePort` endpoints where one object sends and receives | `servePostMessage` |
| `chromeRuntimeTransport` | Extension pages, content scripts, tabs, background workers | Register `hermes.getListener()` with `runtime.onMessage` |
| `broadcastChannelTransport` | Same-origin pages/workers with peer coordination | Elect one peer to dispatch and reply |

All adapters use the same request and response correlation contract. A request/reply message has a `requestId`; a message without one is fire-and-forget. Server broadcasts also omit `requestId` and are delivered through `dispatch.on(type, handler)`.

## postMessage: Worker and MessagePort

Use `postMessageTransport(endpoint)` on the client and `servePostMessage(hermes, endpoint)` beside the router. The endpoint must be the object used for both `postMessage()` and message subscription, such as a Worker or MessagePort. Real MessagePort endpoints are started automatically.

For a browser Worker, pass the `Worker` object to the client transport and use
`self` in the module Worker:

```js
// main module
const worker = new Worker(new URL("./worker-server.js", import.meta.url), {
  type: "module",
});
const dispatch = createHermesClient(postMessageTransport(worker));

// worker-server.js
servePostMessage(hermes, self);
```

The main module owns `dispatch` and the `Worker`, so it closes both. The Worker
side owns the `servePostMessage` listener; termination releases it with the
Worker global. If the Worker remains alive and changes routers, retain the
unsubscribe function returned by `servePostMessage()` and call it before
installing the replacement. In a browser, package imports and the module
Worker URL need a bundler or dev server; a raw `file:` page cannot resolve the
bare `hermes-handler/*` specifiers. See the [Worker example troubleshooting
notes](../examples/transports/README.md#worker-troubleshooting).

Transfer lists move supported objects instead of cloning them:

```js
const response = await dispatch({
  type: "image.resize",
  payload: { bytes },
  transfer: [bytes],
  timeoutMs: 10_000,
});
```

After a successful transferring send, the sender must treat transferred buffers as detached. Router handlers can call `ctx.transfer(value)` to transfer response objects back.

Transfer ownership is one-way per send. Do not inspect or include the original
buffer in another message after dispatching it; use the returned buffer when a
handler transfers it back, or allocate a new buffer. Put cleanup in `finally`
when a Worker or port must be released even after a timeout or failed clone.

If cloning or transferring a reply throws, `servePostMessage` tries once to
send a plain error with the original request ID and no transfer list. It
does not run the handler again. A disconnected port may drop both messages,
so keep a client timeout or abort signal for requests that must settle.

`AbortSignal` and client timeout stop the local caller from waiting. They do not cancel remote work. A remote cancellation protocol must be modeled as its own message if the operation needs cooperative cancellation.

For fire-and-forget delivery, call the transport directly without a `requestId`:

```js
transport.send({ type: "telemetry.record", payload: event });
```

The receiving handler must still return a value or call `ctx.send()` so its own lifecycle settles cleanly. The serving adapter suppresses the reply when the inbound message has no request ID.

### Window and iframe boundary

The current `postMessageTransport` accepts one object for both sending and listening. Browser parent/child messaging uses different objects: messages are sent to the remote window but received on the local window. Do not pass `parent`, `top`, or an iframe's `contentWindow` directly to this adapter.

For cross-window RPC, provide a small custom `{ send, subscribe }` transport that sends to the remote window and subscribes on the local window. Apply an exact `targetOrigin`, and validate both `event.origin` and `event.source` before forwarding an inbound message to Hermes. The router side needs the corresponding local-listener/remote-reply bridge.

Discriminator fields can help route application messages but are not authentication. Do not accept privileged commands solely because a caller supplied an expected string field.

## Chrome runtime ownership

The client uses `chromeRuntimeTransport()`. The background/content side should register the router listener directly so Chrome owns its asynchronous `sendResponse` lifecycle:

```js
const listener = hermes.getListener();
chrome.runtime.onMessage.addListener(listener);
```

Omit `tabId` to use `runtime.sendMessage`. When you supply a tab ID, including
`0`, the adapter uses only `tabs.sendMessage`. If that API is unavailable,
the client resolves the request with `ok: false` and the request ID in
`info.requestId`. The message stays out of the runtime channel.

The promise returned by `sendMessage` belongs to one request. A missing,
unreadable or mismatched reply ID produces an error with the original
`info.requestId`. The adapter ignores direct replies to fire-and-forget
sends. Use `runtime.onMessage` for incoming broadcasts.

Only the context that owns the handler map should install the router listener.
When several listeners share a runtime, use `ignoreUnknown` or `shouldHandle`
to decide which messages each listener claims.

## BroadcastChannel peers

BroadcastChannel has no dedicated server endpoint. Choose exactly one peer to dispatch request messages and send their response envelopes. Other peers use `createHermesClient()` normally. Multiple replying peers can race on the same `requestId`, so leader ownership must be explicit.

BroadcastChannel is same-origin delivery, not an authorization layer. Validate privileged payloads at the router boundary.

## Cleanup

`dispatch.close()` is terminal: it unsubscribes, settles pending requests, clears broadcast handlers, and prevents later sends. It does not terminate a Worker, close a MessagePort, or close a BroadcastChannel. The code that created those resources still owns them:

```js
dispatch.close();
port.close();
channel.close();
worker.terminate();
```

Keep the unsubscribe function returned by `servePostMessage()` or a raw transport subscription and call it during shutdown when the serving context remains alive. Worker termination releases listeners owned by that global context.

See [`examples/transports`](../examples/transports/) for focused integrations.

### Worker troubleshooting

- A timeout usually means the Worker module failed before installing its
  listener. Check the Worker console for an import, URL, MIME-type or
  cross-origin error, then verify that `postMessageTransport()` received the
  `Worker` object rather than the URL used to construct it.
- A `DataCloneError` means a request or response contains a non-cloneable value,
  or a transferable was reused after ownership moved. Narrow the payload and
  transfer only its transferable buffers.
- `dispatch.close()` stops Hermes dispatching but does not terminate the Worker,
  close a `MessagePort`, or close a `BroadcastChannel`. The resource owner must
  perform that second teardown step.
