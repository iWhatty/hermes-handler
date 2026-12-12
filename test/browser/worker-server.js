import { HermesHandler } from "/dist/HermesHandler.js";
import { servePostMessage } from "/dist/transports/postmessage.js";

const hermes = new HermesHandler({
    sum: (message) => message.payload.left + message.payload.right,
    transfer: (message, ctx) => {
        const source = new Uint8Array(message.payload.buffer);
        const buffer = new Uint8Array(source);
        ctx.transfer(buffer.buffer);
        return { buffer: buffer.buffer };
    },
    pending: async (message) => {
        self.postMessage({ type: "worker.ready", payload: { requestId: message.requestId } });
        await new Promise(() => {});
    },
});

servePostMessage(hermes, self);
