import { HermesHandler } from "/dist/HermesHandler.js";
import { servePostMessage } from "/dist/transports/postmessage.js";

let replyBuffer;
let lateReply;
let lateUnrelated;
const hermes = new HermesHandler({
    sum: (message) => message.payload.left + message.payload.right,
    transfer: (message, ctx) => {
        replyBuffer = message.payload.buffer;
        ctx.transfer(replyBuffer);
        return { buffer: replyBuffer };
    },
    lateTransfer: (message, ctx) => {
        lateReply = new ArrayBuffer(8);
        lateUnrelated = undefined;
        ctx.transfer(lateReply);
        const addLateTransfer = () => {
            lateUnrelated = new ArrayBuffer(32);
            ctx.transfer(lateUnrelated);
        };
        ctx.signal.addEventListener(
            "abort",
            message.payload?.queued ? () => queueMicrotask(addLateTransfer) : addLateTransfer,
        );
        return { buffer: lateReply };
    },
    lateTransferStatus: () => ({
        reply: lateReply?.byteLength,
        unrelated: lateUnrelated?.byteLength,
    }),
    pending: () => {
        self.postMessage({ type: "worker.ready", payload: { detached: replyBuffer.byteLength === 0 } });
        return new Promise(() => {});
    },
});

servePostMessage(hermes, self);
