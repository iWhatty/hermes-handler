# TypeScript

HermesHandler ships declarations for all public entry points. Both `hermes-handler` and `hermes-handler/client` support typed client dispatch.

## Infer routes from handlers

Keep the handler map as a named value, then derive its route table with `Routes`:

```ts
import {
  HermesHandler,
  createHermesClient,
  type ClientOf,
  type HermesClientTransport,
  type Routes,
} from "hermes-handler";

const handlers = {
  ping: (): "pong" => "pong",
  echo: (msg: { payload: { value: string } }) => ({ value: msg.payload.value }),
};

const hermes = new HermesHandler(handlers);
type AppRoutes = Routes<typeof handlers>;
type AppClient = ClientOf<typeof hermes>;

const transport: HermesClientTransport = {
  send: (message, transfer) => {
    void message;
    void transfer;
  },
  subscribe: (receive) => {
    void receive;
    return () => {};
  },
};

const client: AppClient = createHermesClient<AppRoutes>(transport);
```

`Routes<typeof handlers>` is the route table accepted by the generic root client factory. `ClientOf<typeof hermes>` is the corresponding callable client type; it is useful as an annotation, but it is not the generic argument to `createHermesClient`.

## Narrow responses with `ok`

Every typed dispatch resolves to a `HermesResponse<T>` discriminated union. Check `ok` before reading branch-specific fields:

```ts
const response = await client({
  type: "echo",
  payload: { value: "hello" },
});

if (response.ok) {
  response.result?.value;
} else {
  console.error(response.error, response.info);
}
```

`result` remains optional because the public success envelope permits successful responses without a result.

## Payloads by default

The default client checks route names and supplied payload shapes. It accepts
an omitted `payload` even when the handler declares a required one.

```ts
await client({ type: "echo" }); // accepted by the default client

await client({
  type: "echo",
  // @ts-expect-error value must be a string when payload is supplied
  payload: { value: 42 },
});
```

## Require payloads by route

Enable `strictNullChecks` in TypeScript. Use `StrictRoutes` to retain the
distinction between a handler with no payload, an optional payload and a
required payload. Pass `"strict"` as the second type argument to the client
factory. This works from either entry point.

```ts
import { createHermesClient, type StrictRoutes } from "hermes-handler/client";

const routes = {
  ping: () => "pong" as const,
  list: (msg: { payload?: { limit: number } }) => msg.payload?.limit ?? 10,
  echo: (msg: { payload: { value: string } }) => msg.payload.value,
};

type Api = StrictRoutes<typeof routes>;
const strictClient = createHermesClient<Api, "strict">(transport);

await strictClient({ type: "ping" });
await strictClient({ type: "list" });
await strictClient({ type: "list", payload: { limit: 5 } });
const reply = await strictClient({ type: "echo", payload: { value: "hi" } });
if (reply.ok) reply.result?.toUpperCase();

// @ts-expect-error echo requires a payload
await strictClient({ type: "echo" });
// @ts-expect-error ping takes no payload
await strictClient({ type: "ping", payload: 1 });
```

For a manually written route table, use `request: never` for no payload,
`request: P | undefined` for an optional payload and `request: P` for a
required payload when `P` excludes `undefined`. Use `StrictHermesClient<Api>`
to type a client parameter and `StrictHermesClientRequest<Api>` to type a
request before dispatch.

These checks apply at compile time. Validate messages from other contexts
before relying on their contents at runtime.

### Infer the client result

`StrictRoutes` follows response normalization. A handler returning
`{ ok: true, result: { count: 3 } }` and one returning the shorthand
`{ ok: true, count: 3 }` both expose `reply.result?.count` after you check
`reply.ok`. A plain return value already represents the result. An error
branch contributes no success result.

Use `HermesNormalizedResultOf<typeof handler>` to extract that value type
from one handler. The existing `HermesResponseOf` and `Routes` types keep
the handler's original return shape after awaiting it.

## Custom guard refusals

`guard.check()` returns `null` when it accepts a message. A refusal can come
from the boundary or your gate. Give a custom refusal a literal `info.code`
so TypeScript can narrow its metadata without a cast.

```ts
import { createGuard, defineBoundary } from "hermes-handler/guard";

const boundary = defineBoundary("editor", ["save"], {
  rules: () => ({ save: { feature: "enhance" } }),
});
const guard = createGuard(boundary, () => "page", {
  gate: (rule) => rule.feature === "enhance" ? {
    ok: false as const,
    error: "Enhance is unavailable",
    info: { code: "FEATURE_HELD" as const, feature: rule.feature },
  } : null,
});

const refusal = guard.check("save", {});
if (refusal?.info.code === "FEATURE_HELD") {
  console.log(refusal.info.feature);
}
```

This inference applies to `guard.check()`. A router using `guard.middleware`
still returns its standard Hermes response type.

## Root entry and client subpath

The root entry and size-focused `hermes-handler/client` subpath expose the same generic `createHermesClient` API. The client subpath advertises only client runtime values, plus client-focused types:

```ts
import { type RoutesOf } from "hermes-handler";
import { createHermesClient } from "hermes-handler/client";

type AppRoutes = RoutesOf<typeof hermes>;
const client = createHermesClient<AppRoutes>(transport);
```

See [`examples/typescript`](../examples/typescript/) for a compile-checked version of the recommended pattern.
