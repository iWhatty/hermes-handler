// Exercise the public package across a real Node worker boundary.
import assert from "node:assert/strict";
import { isMainThread, MessageChannel, Worker, workerData } from "node:worker_threads";
import { HermesHandler } from "hermes-handler";
import { createHermesClient } from "hermes-handler/client";
import { postMessageTransport, servePostMessage } from "hermes-handler/transports/postmessage";

if (isMainThread) {
    // Node's Worker uses EventEmitter. Pass a MessagePort for the Web API.
    const { port1, port2 } = new MessageChannel();
    const worker = new Worker(new URL(import.meta.url), { workerData: port2, transferList: [port2] });
    const dispatch = createHermesClient(postMessageTransport(port1));
    worker.once("exit", () => dispatch.close());

    let timer;
    const failure = new Promise((_, reject) => {
        worker.once("error", reject);
        timer = setTimeout(() => reject(new Error("Worker check timed out")), 10_000);
    });
    try {
        await Promise.race([checkWorker(dispatch, worker), failure]);
        console.log("Verified Node worker transfers and shutdown.");
    } finally {
        clearTimeout(timer);
        dispatch.close();
        port1.close();
        await worker.terminate();
    }
} else {
    const port = workerData;
    let sent;
    servePostMessage(new HermesHandler({
        increment({ payload }, ctx) {
            new Uint8Array(payload)[0]++;
            sent = payload;
            ctx.transfer(payload);
            return { ok: true, result: payload };
        },
        remaining: () => ({ ok: true, result: sent.byteLength }),
        wait: () => {
            port.postMessage({ type: "started" });
            return new Promise(() => {});
        },
    }), port);
}

async function checkWorker(dispatch, worker) {
    const buffer = Uint8Array.of(41).buffer;
    const reply = await dispatch({ type: "increment", payload: buffer, transfer: [buffer] });
    assert.equal(buffer.byteLength, 0, "request buffer was cloned");
    assert.equal(reply.ok, true);
    assert.deepEqual(new Uint8Array(reply.result), Uint8Array.of(42));
    assert.deepEqual(await dispatch({ type: "remaining" }), { ok: true, result: 0 });

    // Terminate only after the worker confirms it has an unanswered request.
    const started = new Promise(resolve => dispatch.on("started", resolve));
    const pending = dispatch({ type: "wait", timeoutMs: 0 });
    await started;
    await worker.terminate();
    const closed = await pending;
    assert.equal(closed.ok, false);
    assert.equal(closed.info.closed, true);
}
