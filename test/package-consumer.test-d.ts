import {
    HermesHandler,
    createHermesClient as createRootClient,
    getTransferList,
    setTransferList,
    type HermesResponse,
    type HermesNormalizedResultOf,
    type StrictHermesClient,
    type StrictHermesClientRequest,
} from "hermes-handler";
import {
    createHermesClient,
    type CreateHermesClientOptions,
    type HermesClientResponse,
    type RoutesOf,
    type StrictRoutes,
} from "hermes-handler/client";
import { classifySender, createGuard, defineBoundary } from "hermes-handler/guard";
import {
    postMessageTransport,
    servePostMessage,
    type PostMessageTransportOptions,
    type ServePostMessageOptions,
} from "hermes-handler/transports/postmessage";
import {
    chromeRuntimeTransport,
    type ChromeRuntimeTransportOptions,
} from "hermes-handler/transports/chrome-runtime";
import {
    broadcastChannelTransport,
    type BroadcastChannelTransportOptions,
} from "hermes-handler/transports/broadcast-channel";

const transport: CreateHermesClientOptions = {
    send: async () => {},
    subscribe: () => () => {},
};

const rootClient = createRootClient(transport);
const client = createHermesClient(transport);
const queuedMessages: unknown[] = [];
const queuedClient = createHermesClient({
    ...transport,
    send: (msg) => queuedMessages.push(msg),
});
const asyncClient = createRootClient({
    ...transport,
    send: async () => "sent",
});
const router = new HermesHandler({
    ping: () => "pong" as const,
    echo: (msg: { payload: { value: string } }) => msg.payload.value,
});
type AppRoutes = RoutesOf<typeof router>;
const typedRootClient = createRootClient<AppRoutes>(transport);
const typedClient = createHermesClient<AppRoutes>(transport);
const endpoint = /** @type {any} */ ({});
const boundary = defineBoundary("package-contract", ["ping"] as const, {
    rules: () => ({ ping: { feature: "enhance" } }),
});
const guardedRouter = new HermesHandler(boundary.pair({ ping: () => "pong" as const }), {
    shouldHandle: boundary.owns,
});
const guard = createGuard(boundary, (sender) => classifySender(sender, {
    origin: "chrome-extension://test/",
}), {
    gate: (rule) => rule.feature === "enhance" ? {
        ok: false as const,
        error: "Enhance is unavailable",
        info: { code: "FEATURE_HELD" as const, feature: rule.feature },
    } : null,
});
guardedRouter.use(guard.middleware);
const refusal = guard.check("ping", { url: "chrome-extension://test/popup.html" });
if (refusal?.info.code === "FEATURE_HELD") {
    const feature: string = refusal.info.feature;
    void feature;
    // @ts-expect-error custom refusal metadata retains its type
    const invalid: number = refusal.info.feature;
    void invalid;
}

// Consumers with exactOptionalPropertyTypes can forward unset overrides.
const postOptions: PostMessageTransportOptions = {
    outbound: undefined,
    inbound: undefined,
    targetOrigin: undefined,
    filter: undefined,
};
const serveOptions: ServePostMessageOptions = { ...postOptions };
const chromeOptions: ChromeRuntimeTransportOptions = { tabId: undefined };
const broadcastOptions: BroadcastChannelTransportOptions = { Channel: undefined };

postMessageTransport(endpoint, postOptions);
servePostMessage(router, endpoint, serveOptions);
chromeRuntimeTransport(chromeOptions);
broadcastChannelTransport("package-contract", broadcastOptions);

const response: HermesResponse<string> = { ok: true, result: "pong" };
const clientResponse: HermesClientResponse<string> = response;
getTransferList(response);
setTransferList(response, []);

void rootClient;
void client;
void queuedClient;
void asyncClient;
void clientResponse;

const handlers = {
    ping: (_msg: {}) => "pong" as const,
    search: (msg?: { payload?: { query: string } }) => msg?.payload?.query,
    save: { handler: async (msg: { payload: { id: string } }) => msg.payload.id },
    envelope: async () => ({ ok: true, result: { count: 1 } }),
};
type SubpathStrictRoutes = StrictRoutes<typeof handlers>;
const subpathStrict = createHermesClient<SubpathStrictRoutes, "strict">(transport);
type ConsumerEnvelopeResult = HermesNormalizedResultOf<typeof handlers.envelope>;
const consumerEnvelopeResult: ConsumerEnvelopeResult = { count: 1 };
void consumerEnvelopeResult;

type ConsumerStrictRoutes = {
    ping: { request: never; response: "pong" };
    search: { request: { query: string } | undefined; response: string[] };
    save: { request: { id: string }; response: { saved: true } };
};
const consumerStrict: StrictHermesClient<ConsumerStrictRoutes> =
    createRootClient<ConsumerStrictRoutes, "strict">(transport);
const consumerStrictRequest: StrictHermesClientRequest<ConsumerStrictRoutes, "save"> = {
    type: "save",
    payload: { id: "consumer" },
};
void consumerStrictRequest;

async function checkStrictConsumer() {
    await subpathStrict({ type: "ping" });
    // @ts-expect-error an empty message has no payload key
    await subpathStrict({ type: "ping", payload: true });
    await subpathStrict({ type: "search" });
    await subpathStrict({ type: "search", payload: { query: "item" } });
    // @ts-expect-error a configured handler still requires its payload
    await subpathStrict({ type: "save" });
    // @ts-expect-error a search payload cannot be paired with save
    await subpathStrict({ type: "save", payload: { query: "item" } });
    const result: HermesResponse<string> = await subpathStrict({
        type: "save", payload: { id: "item" }, transfer: [], timeoutMs: 100,
    });
    void result;
    const envelope = await subpathStrict({ type: "envelope" });
    if (envelope.ok) {
        const count: number = envelope.result!.count;
        void count;
        // @ts-expect-error the strict client unwraps the handler envelope once
        void envelope.result!.result;
    }

    await consumerStrict({ type: "ping" });
    // @ts-expect-error public strict client rejects payload on ping
    await consumerStrict({ type: "ping", payload: true });
    await consumerStrict({ type: "search" });
    await consumerStrict({ type: "search", payload: { query: "term" } });
    // @ts-expect-error public strict client requires save payload
    await consumerStrict({ type: "save" });
    const saved = await consumerStrict({ type: "save", payload: { id: "s-1" } });
    if (saved.ok) {
        const ok: true = saved.result!.saved;
        void ok;
    }
}
void checkStrictConsumer;

async function checkTypedClients() {
    const rootResponse = await typedRootClient({ type: "ping" });
    if (rootResponse.ok) {
        const result: "pong" | undefined = rootResponse.result;
        void result;
    }

    // Payload presence remains intentionally permissive for compatibility.
    const clientResponse = await typedClient({ type: "echo" });
    if (clientResponse.ok) {
        const result: string | undefined = clientResponse.result;
        void result;
    }
}
void checkTypedClients;
