# Upgrading from 1.3.1 to 1.4.0

Review Chrome message routing, transfer timing, subscriptions and batch
registration before upgrading. The stricter TypeScript checks are optional.
The request and response envelopes stay the same.

## Choose the Chrome destination

A client with a `tabId` uses `tabs.sendMessage`, including when the ID is
`0`. If the tabs API is missing, the request fails with `ok: false` and
the original `info.requestId`. Earlier builds could deliver it to a runtime
listener instead.

```js
import { createHermesClient } from "hermes-handler/client";
import { chromeRuntimeTransport } from "hermes-handler/transports/chrome-runtime";

// Use this in an extension context with access to tabs.sendMessage.
const forTab = (tabId) => createHermesClient(chromeRuntimeTransport({ tabId }));

// Omit tabId when the runtime is the intended destination.
const runtimeClient = createHermesClient(chromeRuntimeTransport());
```

If you wrote a custom responder, echo the incoming `requestId` in each
reply. `hermes.getListener()` already does this by default. A missing or
mismatched ID now fails the originating call. Direct replies to sends
without a request ID are ignored. Send broadcasts separately so listeners
receive them through `runtime.onMessage`.

## Declare transfers before cleanup

Call `ctx.transfer(buffer)` while preparing the reply in a handler or
middleware. Once dispatch starts cleanup, further calls are ignored. This
includes calls from the router's abort listeners and work that continues
after dispatch has timed out. Earlier transfers still apply, so only
register buffers you intend to give up.

Workers can now initiate requests with `postMessageTransport(self)`. If
both sides initiate requests on the same channel, use separate direction
labels or ports to avoid confusing a request with a reply that has the same
ID. See [two-way calls on one MessagePort](TRANSPORTS.md#two-way-calls-on-one-messageport).

## Handle failed transfers

When a response cannot be cloned or transferred, `servePostMessage` makes
one attempt to return an error without the original result or transfer
list. The handler may already have completed. Check for side effects before
retrying. Keep a timeout or abort signal for calls that must settle if the
port disconnects.

## Update subscriptions and shutdown

A broadcast reaches each active subscription at most once. Removing a
handler before its turn skips it. Adding or re-adding a handler takes effect
on the next broadcast. Calling `close()` stops delivery immediately.

```js
const unsubscribe = client.on("status", onStatus);

// When the view is removed, detach just its subscription.
unsubscribe();

// When the whole client is finished, settle all remaining requests.
client.close();
```

In 1.4.0, if transport cleanup aborts a pending request during `close()`,
the request resolves with `info.closed === true`. If your application
distinguishes shutdown from cancellation, handle this case separately
from `info.aborted`. Create a new client to resume sending. Your code
still owns the [worker, port or channel](TRANSPORTS.md#cleanup).

If you're upgrading directly from 1.3.0, you also get the 1.3.1 fix for
request setup. Closing the client during setup prevents the send and
settles the call even with timeouts disabled.

## Register routes together

If any entry in `registerMany()` fails validation, the whole batch is
rejected and existing routes stay unchanged. Use individual `register()`
calls if each valid entry should take effect independently.

## Opt in to strict TypeScript checks

The default client continues to accept omitted payloads. To require them
by route, enable `strictNullChecks` and pass `"strict"` as the second type
argument. The runtime transport stays the same.

```ts
import {
  createHermesClient,
  type HermesClientTransport,
  type StrictRoutes,
} from "hermes-handler/client";

declare const transport: HermesClientTransport;

const handlers = {
  ping: () => "pong" as const,
  list: (message: { payload?: { limit: number } }) =>
    message.payload?.limit ?? 10,
  save: (message: { payload: { id: string } }) =>
    ({ ok: true, result: { saved: message.payload.id } }),
};

type Api = StrictRoutes<typeof handlers>;
const client = createHermesClient<Api, "strict">(transport);

await client({ type: "ping" });
await client({ type: "list" });
await client({ type: "list", payload: { limit: 5 } });
const reply = await client({ type: "save", payload: { id: "item-1" } });
if (reply.ok) reply.result?.saved;

// @ts-expect-error save requires a payload
await client({ type: "save" });
// @ts-expect-error ping takes no payload
await client({ type: "ping", payload: 1 });
```

See the [TypeScript guide](TYPESCRIPT.md#require-payloads-by-route) for
manually written route tables and normalized result inference.
