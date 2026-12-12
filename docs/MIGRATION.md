# Migration guide

This guide covers the changes in the current Unreleased build after
`hermes-handler` 1.3.1. The default client and existing route types remain
backward compatible.

## Chrome tab targeting

When `chromeRuntimeTransport({ tabId })` receives a tab ID, including `0`, it
now requires `chrome.tabs.sendMessage`. It no longer falls back to
`chrome.runtime.sendMessage`, because that can deliver a request to the wrong
context. If the tabs API is unavailable, the request resolves with a correlated
error response.

Choose the transport target explicitly:

```js
// Deliver to this tab. The extension needs the tabs API in this context.
const tabClient = createHermesClient(
  chromeRuntimeTransport({ tabId: tab.id }),
);

// Deliver through the extension runtime instead.
const runtimeClient = createHermesClient(chromeRuntimeTransport());
```

Treat a failed tab-targeted request as a delivery error and surface it or retry
after the target tab is ready. A `tabId` of `0` is a valid target.

## Subscriber and client lifecycle

Broadcast subscriptions are snapshotted for each delivery. A subscription
removed before its turn is skipped, and a subscription added again starts with
the next broadcast. Calling `close()` stops the remaining delivery, removes the
client's transport subscription, clears broadcast handlers, settles pending
requests, and prevents future sends. It is terminal.

```js
const unsubscribe = client.on("status", onStatus);

// During teardown, either operation is safe to call more than once.
unsubscribe();
client.close();
```

`client.close()` only closes Hermes client state. It does not terminate a
Worker, close a `MessagePort` or close a `BroadcastChannel`; the code that
created those resources still owns them. See the
[transport cleanup guide](./TRANSPORTS.md#cleanup) for the corresponding
resource teardown.

## Opt in to strict route payloads

The default client still permits an omitted `payload` for compatibility. To
make no-payload, optional-payload and required-payload routes distinct at
compile time, derive `StrictRoutes` from the handler map and select strict mode:

```ts
import { createHermesClient, type StrictRoutes } from "hermes-handler/client";

const handlers = {
  ping: () => "pong" as const,
  list: (message: { payload?: { limit: number } }) =>
    message.payload?.limit ?? 10,
  save: (message: { payload: { id: string } }) =>
    ({ saved: message.payload.id }),
};

type Api = StrictRoutes<typeof handlers>;
const client = createHermesClient<Api, "strict">(transport);

await client({ type: "ping" });
await client({ type: "list" });
await client({ type: "list", payload: { limit: 5 } });
await client({ type: "save", payload: { id: "item-1" } });

// @ts-expect-error save requires a payload
await client({ type: "save" });
// @ts-expect-error ping does not accept a payload
await client({ type: "ping", payload: 1 });
```

`StrictRoutes` and the strict client mode are type-only additions. Existing
`Routes`, `HermesClient`, and zero- or one-argument `createHermesClient` calls
retain their current permissive behavior. See the
[TypeScript guide](./TYPESCRIPT.md#require-payloads-by-route) for manually
written route tables and normalized result inference.

## Upgrade checklist

1. If a Chrome client supplies `tabId`, verify that `tabs.sendMessage` is
   available and handle its correlated error response.
2. Call `client.close()` when the client is no longer used; close the underlying
   Worker, port, or channel separately when your code owns it.
3. Adopt `StrictRoutes` only where compile-time payload presence checks are
   useful; no migration is required for existing permissive clients.
