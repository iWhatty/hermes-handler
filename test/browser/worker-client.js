import { createHermesClient } from "/dist/client.js";
import { postMessageTransport } from "/dist/transports/postmessage.js";

const dispatch = createHermesClient({
    ...postMessageTransport(self),
    defaultTimeoutMs: 1000,
});
const response = await dispatch({ type: "reverse", payload: { source: "worker" } });
self.postMessage({ type: "reverse.result", payload: response });
dispatch.close();
