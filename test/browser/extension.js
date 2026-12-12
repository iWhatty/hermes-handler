import { HermesHandler, createHermesClient } from "../../dist/index.js";
import { chromeRuntimeTransport } from "../../dist/transports/chrome-runtime.js";

function listen(handlers) {
    const router = new HermesHandler(handlers, { ignoreUnknown: true });
    chrome.runtime.onMessage.addListener(router.getListener());
}

async function request(type, tabId, payload) {
    const client = createHermesClient({
        ...chromeRuntimeTransport({ tabId }),
        idGen: () => type + "-id",
        defaultTimeoutMs: 3000,
    });
    try {
        return await client({ type, payload });
    } finally {
        client.close();
    }
}

if (typeof document === "undefined") {
    listen({
        relay: async (message, ctx) => {
            if (!Number.isInteger(ctx.tabId)) throw new Error("Missing sender tab");
            return request("echo", ctx.tabId, message.payload);
        },
        // A content script targeting a tab must never fall back to this route.
        unavailable: () => "wrong destination",
    });
    listen({ other: () => "second listener" });
    listen({ mismatch: () => ({ ok: true, result: "wrong request", requestId: "other-id" }) });
} else {
    listen({ echo: (message) => message.payload });
    (async () => {
        const relay = await request("relay", undefined, "from tab");
        const other = await request("other");
        const unavailable = await request("unavailable", 0);
        const mismatch = await request("mismatch");
        document.body.textContent = JSON.stringify({ relay, other, unavailable, mismatch });
    })().catch((error) => { document.body.textContent = String(error); });
}
