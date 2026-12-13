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

For requests that start in the Worker, swap the roles. Use
`createHermesClient(postMessageTransport(self))` inside the Worker and
`servePostMessage(hermes, worker)` on the page. When both sides initiate
requests, use separate message discriminators or ports for each direction.
See the [Worker example and troubleshooting notes](../examples/transports/README.md#run-the-browser-worker-example).

Transfer lists move supported objects instead of cloning them:

```js
const response = await dispatch({
  type: "image.resize",
  payload: { bytes },
  transfer: [bytes],
  timeoutMs: 10_000,
});
```

A successful send detaches the original buffer. The handler can call
`ctx.transfer(bytes)` and return the buffer in its result. Use that returned
buffer for further work, or make a copy before sending if you need the input.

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

### Two-way calls on one MessagePort

When both peers initiate calls, their request IDs can overlap. Without
filtering, a client can mistake an incoming request for a malformed reply.
Use the same label on the initiating client and the **opposite** server.
The request and its reply both carry that label.

```js
import { HermesHandler, createHermesClient } from "hermes-handler";
import { postMessageTransport, servePostMessage } from "hermes-handler/transports/postmessage";

const { port1, port2 } = new MessageChannel();
const fromA = { outbound: { initiator: "A" }, inbound: { initiator: "A" } };
const fromB = { outbound: { initiator: "B" }, inbound: { initiator: "B" } };

const stopA = servePostMessage(new HermesHandler({ ping: () => "A" }), port1, fromB);
const stopB = servePostMessage(new HermesHandler({ ping: () => "B" }), port2, fromA);
const clientA = createHermesClient(postMessageTransport(port1, fromA));
const clientB = createHermesClient(postMessageTransport(port2, fromB));

try {
  const replies = await Promise.all([clientA({ type: "ping" }), clientB({ type: "ping" })]);
  console.log(replies); // [{ ok: true, result: "B" }, { ok: true, result: "A" }]
} finally {
  clientA.close();
  clientB.close();
  stopA();
  stopB();
  port1.close();
  port2.close();
}
```

Labels only route messages. Authenticate peers separately where required.
Keep request IDs unique among concurrent calls from each client.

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

## Node worker threads

Node's `Worker` uses EventEmitter. Pass a `MessagePort` from
`node:worker_threads` to the worker so both endpoints support
`addEventListener`. The adapter starts each port when it subscribes.

```js
// main.mjs
import { MessageChannel, Worker } from "node:worker_threads";
import { createHermesClient } from "hermes-handler/client";
import { postMessageTransport } from "hermes-handler/transports/postmessage";

const { port1, port2 } = new MessageChannel();
const worker = new Worker(new URL("./worker.mjs", import.meta.url), {
  workerData: port2,
  transferList: [port2],
});
const dispatch = createHermesClient(postMessageTransport(port1));
worker.once("error", (error) => console.error(error));
worker.once("exit", () => dispatch.close());
try {
  console.log(await dispatch({ type: "ping" }));
} finally {
  dispatch.close();
  port1.close();
  await worker.terminate();
}
```

```js
// worker.mjs
import { workerData } from "node:worker_threads";
import { HermesHandler } from "hermes-handler";
import { servePostMessage } from "hermes-handler/transports/postmessage";

servePostMessage(new HermesHandler({ ping: () => "pong" }), workerData);
```

Run `node main.mjs` to see `{ ok: true, result: 'pong' }`. The
[worker check](../scripts/check-worker.mjs) also demonstrates transferring
an ArrayBuffer and settling an unanswered request when the worker exits.
