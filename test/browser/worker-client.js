import { createHermesClient } from "/dist/client.js";
import { postMessageTransport } from "/dist/transports/postmessage.js";

const dispatch = createHermesClient(postMessageTransport(self));
const buffer = Uint8Array.of(41).buffer;
const response = await dispatch({ type: "reverse", payload: buffer, transfer: [buffer] });
self.postMessage({ type: "reverse.result", payload: { ...response, detached: buffer.byteLength === 0 } });
dispatch.close();
