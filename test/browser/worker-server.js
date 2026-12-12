import { HermesHandler } from "/dist/HermesHandler.js";
import { servePostMessage } from "/dist/transports/postmessage.js";

let replyBuffer;
const hermes = new HermesHandler({
    sum: (message) => message.payload.left + message.payload.right,
    transfer: (message, ctx) => {
        replyBuffer = message.payload.buffer;
        ctx.transfer(replyBuffer);
        return { buffer: replyBuffer };
    },
    pending: () => {
        self.postMessage({ type: "worker.ready", payload: { detached: replyBuffer.byteLength === 0 } });
        return new Promise(() => {});
    },
});

servePostMessage(hermes, self);
