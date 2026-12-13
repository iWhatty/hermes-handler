import { describe, it, expect, vi } from "vitest";
import { createHermesClient } from "../src/client.js";
import { HermesHandler } from "../src/HermesHandler.js";
import { getTransferList, setTransferList } from "../src/internal/transfer.js";
import { postMessageTransport, servePostMessage } from "../src/transports/postmessage.js";

/**
 * Minimal postMessage-shaped endpoint pair, MessageChannel-style: what one
 * side posts, the other side's 'message' listeners receive (async, like a
 * real port). Captures transfer lists so tests can assert zero-copy intent
 * without a DOM.
 */
function endpointPair() {
    const make = () => ({
        listeners: new Set(),
        posted: [],
        peer: null,
        postMessage(msg, transfer) {
            this.posted.push({ msg, transfer });
            queueMicrotask(() => {
                for (const l of this.peer.listeners) l({ data: msg });
            });
        },
        addEventListener(_type, l) { this.listeners.add(l); },
        removeEventListener(_type, l) { this.listeners.delete(l); },
    });
    const a = make();
    const b = make();
    a.peer = b;
    b.peer = a;
    return [a, b];
}

describe("transfer registry (internal/transfer.js)", () => {
    it("round-trips a transfer list keyed by envelope identity", () => {
        const envelope = Object.freeze({ ok: true, result: 1 });
        const buf = new ArrayBuffer(8);
        setTransferList(envelope, [buf]);
        expect(getTransferList(envelope)).toEqual([buf]);
    });

    it("returns [] for envelopes with no registered list", () => {
        expect(getTransferList({ ok: true })).toEqual([]);
        expect(getTransferList(null)).toEqual([]);
        expect(getTransferList(undefined)).toEqual([]);
    });

    it("ignores empty or non-array lists", () => {
        const envelope = { ok: true };
        setTransferList(envelope, []);
        setTransferList(envelope, "nope");
        expect(getTransferList(envelope)).toEqual([]);
    });
});

describe("client request transfer", () => {
    it("forwards request.transfer as send's second argument", async () => {
        const buf = new ArrayBuffer(16);
        const send = vi.fn((msg) => {
            for (const h of subscribers) h({ ok: true, requestId: msg.requestId });
        });
        const subscribers = new Set();
        const dispatch = createHermesClient({
            send,
            subscribe: (h) => { subscribers.add(h); return () => subscribers.delete(h); },
        });

        await dispatch({ type: "op", payload: { data: buf }, transfer: [buf] });

        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][1]).toEqual([buf]);
    });

    it("passes undefined transfer when the request has none", async () => {
        const send = vi.fn((msg) => {
            for (const h of subscribers) h({ ok: true, requestId: msg.requestId });
        });
        const subscribers = new Set();
        const dispatch = createHermesClient({
            send,
            subscribe: (h) => { subscribers.add(h); return () => subscribers.delete(h); },
        });

        await dispatch({ type: "op" });

        expect(send.mock.calls[0][1]).toBeUndefined();
    });
});

describe("postMessageTransport worker-shaped events", () => {
    it("accepts replies with event.source === null (real Worker/MessagePort behaviour)", async () => {
        // Real MessageEvents from Workers carry source: null (no WindowProxy),
        // not source: undefined. The same-window echo guard must let them
        // through — regression test for the guard treating null as foreign.
        const listeners = new Set();
        const target = {
            postMessage(msg) {
                queueMicrotask(() => {
                    for (const l of listeners) l({ data: { ok: true, result: "pong", requestId: msg.requestId }, source: null });
                });
            },
            addEventListener(_t, l) { listeners.add(l); },
            removeEventListener(_t, l) { listeners.delete(l); },
        };
        const dispatch = createHermesClient(postMessageTransport(target));

        const res = await dispatch({ type: "ping", timeoutMs: 500 });

        expect(res).toEqual({ ok: true, result: "pong" });
    });
});

describe("postMessageTransport transfer forwarding", () => {
    it("uses the worker overload on self even though it has a location", () => {
        const post = vi.fn();
        vi.stubGlobal("location", {});
        vi.stubGlobal("postMessage", post);
        vi.stubGlobal("addEventListener", vi.fn());
        try {
            const transport = postMessageTransport(globalThis);
            const request = { type: "op", requestId: "r1" };
            const transfer = [new ArrayBuffer(8)];
            transport.send(request);
            transport.send(request, transfer);
            expect(post.mock.calls).toStrictEqual([[request], [request, transfer]]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("keeps the target origin and transfer list in the Window argument positions", async () => {
        const endpoint = {
            location: {},
            document: {},
            postMessage: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const targetOrigin = "https://example.test";
        const request = { type: "op", requestId: "r1" };
        const transfer = [new ArrayBuffer(8)];
        const transport = postMessageTransport(endpoint, { targetOrigin });
        transport.send(request, []);
        transport.send(request, transfer);
        expect(endpoint.postMessage.mock.calls).toStrictEqual([
            [request, targetOrigin],
            [request, targetOrigin, transfer],
        ]);

        const response = { ok: true, result: transfer[0], requestId: "r1" };
        setTransferList(response, transfer);
        const stop = servePostMessage({ dispatch: () => response }, endpoint, { targetOrigin });
        try {
            const posted = new Promise((resolve) => endpoint.postMessage.mockImplementationOnce(resolve));
            const [, listener] = endpoint.addEventListener.mock.calls[0];
            listener({ data: request });
            await posted;

            expect(endpoint.postMessage).toHaveBeenLastCalledWith(response, targetOrigin, transfer);
            expect(endpoint.postMessage.mock.contexts).toEqual([endpoint, endpoint, endpoint]);
        } finally {
            stop();
        }
    });

    it("passes the transfer list to a port-style target", () => {
        const [port] = endpointPair();
        const transport = postMessageTransport(port);
        const buf = new ArrayBuffer(8);

        transport.send({ type: "op", requestId: "r1" }, [buf]);

        expect(port.posted[0].transfer).toEqual([buf]);
    });

    it("omits the transfer argument when the list is empty or absent", () => {
        const [port] = endpointPair();
        const transport = postMessageTransport(port);

        transport.send({ type: "a", requestId: "r1" });
        transport.send({ type: "b", requestId: "r2" }, []);

        expect(port.posted[0].transfer).toBeUndefined();
        expect(port.posted[1].transfer).toBeUndefined();
    });
});

describe("ctx.transfer (router)", () => {
    it("registers handler-declared transferables against the response envelope", async () => {
        const buf = new ArrayBuffer(32);
        const hermes = new HermesHandler({
            compute: (_msg, ctx) => {
                ctx.transfer(buf);
                return { ok: true, result: { data: buf } };
            },
        }, { logger: null });

        const res = await hermes.dispatch({ type: "compute", requestId: "r1" });

        expect(res.ok).toBe(true);
        expect(getTransferList(res)).toEqual([buf]);
    });

    it("accumulates across multiple calls and skips null/undefined", async () => {
        const a = new ArrayBuffer(1);
        const b = new ArrayBuffer(2);
        const hermes = new HermesHandler({
            compute: (_msg, ctx) => {
                ctx.transfer(a);
                ctx.transfer(null, b, undefined);
                return 1;
            },
        }, { logger: null });

        const res = await hermes.dispatch({ type: "compute", requestId: "r1" });

        expect(getTransferList(res)).toEqual([a, b]);
    });

    it("ignores transfers requested by abort listeners after completion", async () => {
        const replyBuffer = new ArrayBuffer(8);
        const onAbort = vi.fn(ctx => ctx.transfer(new ArrayBuffer(32)));
        const hermes = new HermesHandler({
            compute: (_msg, ctx) => {
                ctx.transfer(replyBuffer);
                ctx.signal.addEventListener("abort", () => onAbort(ctx));
                return { ok: true, result: { data: replyBuffer } };
            },
        }, { logger: null });

        const res = await hermes.dispatch({ type: "compute" });

        expect(onAbort).toHaveBeenCalledOnce();
        expect(getTransferList(res)).toEqual([replyBuffer]);
    });

    it("ignores queued transfers after a handler timeout", async () => {
        const replyBuffer = new ArrayBuffer(8);
        const lateBuffer = new ArrayBuffer(32);
        let releaseHandler;
        const handlerGate = new Promise((resolve) => { releaseHandler = resolve; });
        let work;
        const hermes = new HermesHandler({
            compute: (_msg, ctx) => {
                ctx.transfer(replyBuffer);
                work = handlerGate.then(() => ctx.transfer(lateBuffer));
                return work;
            },
        }, { logger: null, timeoutMs: 5 });

        const res = await hermes.dispatch({ type: "compute" });
        releaseHandler();
        await work;

        expect(res).toMatchObject({ ok: false, error: expect.stringContaining("timed out") });
        expect(getTransferList(res)).toEqual([replyBuffer]);
    });

    it("leaves envelopes without ctx.transfer unregistered", async () => {
        const hermes = new HermesHandler({ plain: () => 1 }, { logger: null });
        const res = await hermes.dispatch({ type: "plain", requestId: "r1" });
        expect(getTransferList(res)).toEqual([]);
    });
});

describe("servePostMessage", () => {
    it("serves a full client round-trip over an endpoint pair", async () => {
        const [serverPort, clientPort] = endpointPair();
        const hermes = new HermesHandler({
            double: (msg) => msg.payload.value * 2,
        }, { logger: null });
        const stop = servePostMessage(hermes, serverPort);
        const dispatch = createHermesClient(postMessageTransport(clientPort));

        const res = await dispatch({ type: "double", payload: { value: 21 } });

        expect(res).toEqual({ ok: true, result: 42 });
        stop();
    });

    it("replies with the handler's transfer list", async () => {
        const [serverPort, clientPort] = endpointPair();
        const out = new ArrayBuffer(64);
        const hermes = new HermesHandler({
            render: (_msg, ctx) => {
                ctx.transfer(out);
                return { ok: true, result: { data: out } };
            },
        }, { logger: null });
        servePostMessage(hermes, serverPort);
        const dispatch = createHermesClient(postMessageTransport(clientPort));

        const res = await dispatch({ type: "render" });

        expect(res.ok).toBe(true);
        expect(serverPort.posted[0].transfer).toEqual([out]);
    });

    it("does not reply to fire-and-forget messages (no requestId)", async () => {
        const [serverPort, clientPort] = endpointPair();
        const seen = vi.fn();
        const hermes = new HermesHandler({ note: (msg) => { seen(msg.payload); return 1; } }, { logger: null });
        servePostMessage(hermes, serverPort);

        clientPort.postMessage({ type: "note", payload: "hi" });
        await new Promise((r) => setTimeout(r, 10));

        expect(seen).toHaveBeenCalledWith("hi");
        expect(serverPort.posted).toEqual([]);
    });

    it("ignores inbound messages that fail the discriminator", async () => {
        const [serverPort, clientPort] = endpointPair();
        const hermes = new HermesHandler({ op: () => 1 }, { logger: null });
        servePostMessage(hermes, serverPort, { inbound: { source: "app" } });

        clientPort.postMessage({ type: "op", requestId: "r1" });
        await new Promise((r) => setTimeout(r, 10));
        expect(serverPort.posted).toEqual([]);

        clientPort.postMessage({ type: "op", requestId: "r2", source: "app" });
        await new Promise((r) => setTimeout(r, 10));
        expect(serverPort.posted.length).toBe(1);
        expect(serverPort.posted[0].msg).toMatchObject({ ok: true, result: 1, requestId: "r2" });
    });

    it("strips discriminator keys before dispatch and stamps outbound fields", async () => {
        const [serverPort, clientPort] = endpointPair();
        let receivedMsg = null;
        const hermes = new HermesHandler({
            op: (msg) => { receivedMsg = msg; return 1; },
        }, { logger: null });
        servePostMessage(hermes, serverPort, { inbound: { source: "app" }, outbound: { source: "server" } });

        clientPort.postMessage({ type: "op", requestId: "r1", source: "app" });
        await new Promise((r) => setTimeout(r, 10));

        expect(receivedMsg).toEqual({ type: "op", requestId: "r1" });
        expect(serverPort.posted[0].msg.source).toBe("server");
    });

    it("ignores response envelopes echoing on a shared channel", async () => {
        const [serverPort, clientPort] = endpointPair();
        const hermes = new HermesHandler({ op: () => 1 }, { logger: null });
        servePostMessage(hermes, serverPort);

        clientPort.postMessage({ ok: true, result: 9, type: "op", requestId: "r1" });
        await new Promise((r) => setTimeout(r, 10));

        expect(serverPort.posted).toEqual([]);
    });

    it("unsubscribes cleanly", async () => {
        const [serverPort, clientPort] = endpointPair();
        const hermes = new HermesHandler({ op: () => 1 }, { logger: null });
        const stop = servePostMessage(hermes, serverPort);
        stop();

        clientPort.postMessage({ type: "op", requestId: "r1" });
        await new Promise((r) => setTimeout(r, 10));

        expect(serverPort.posted).toEqual([]);
    });

    it("converts synchronous dispatch throws into correlated errors", async () => {
        const [serverPort, clientPort] = endpointPair();
        servePostMessage({
            dispatch: () => { throw new Error("sync failure"); },
        }, serverPort);

        clientPort.postMessage({ type: "op", requestId: "sync-request" });
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(serverPort.posted[0].msg).toEqual({
            ok: false,
            error: "servePostMessage: dispatch threw (sync failure)",
            requestId: "sync-request",
        });
    });

    it("converts rejected dispatch promises into correlated errors", async () => {
        const [serverPort, clientPort] = endpointPair();
        servePostMessage({
            dispatch: () => Promise.reject(new Error("async failure")),
        }, serverPort);

        clientPort.postMessage({ type: "op", requestId: "async-request" });
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(serverPort.posted[0].msg).toEqual({
            ok: false,
            error: "servePostMessage: dispatch rejected (async failure)",
            requestId: "async-request",
        });
    });

    it("consumes rejected fire-and-forget dispatches without replying", async () => {
        const [serverPort, clientPort] = endpointPair();
        const dispatch = vi.fn(() => Promise.reject(new Error("ignored failure")));
        servePostMessage({ dispatch }, serverPort);

        clientPort.postMessage({ type: "note" });
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(serverPort.posted).toEqual([]);
    });

    it("stamps missing correlation without losing response transfers", async () => {
        const [serverPort, clientPort] = endpointPair();
        const buffer = new ArrayBuffer(16);
        const envelope = Object.freeze({ ok: true, result: { buffer } });
        setTransferList(envelope, [buffer]);
        servePostMessage({ dispatch: () => envelope }, serverPort);

        clientPort.postMessage({ type: "op", requestId: "transfer-request" });
        await new Promise((resolve) => setTimeout(resolve, 10));

        const posted = serverPort.posted[0];
        expect(posted.msg).toEqual({
            ok: true,
            result: { buffer },
            requestId: "transfer-request",
        });
        expect(posted.transfer).toEqual([buffer]);
        expect(getTransferList(posted.msg)).toEqual([buffer]);
        expect("requestId" in envelope).toBe(false);
    });

    it("never overrides an explicit response requestId", async () => {
        const [serverPort, clientPort] = endpointPair();
        servePostMessage({
            dispatch: () => ({
                ok: true,
                result: "done",
                requestId: "response-request",
            }),
        }, serverPort);

        clientPort.postMessage({ type: "op", requestId: "inbound-request" });
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(serverPort.posted[0].msg).toEqual({
            ok: true,
            result: "done",
            requestId: "response-request",
        });
    });
    it("validates its arguments", () => {
        const [port] = endpointPair();
        expect(() => servePostMessage({}, port)).toThrow(TypeError);
        expect(() => servePostMessage(new HermesHandler({}, { logger: null }), {})).toThrow(TypeError);
    });
});

describe("end-to-end zero-copy intent", () => {
    it("client transfer out, ctx.transfer back — both directions captured", async () => {
        const [serverPort, clientPort] = endpointPair();
        const hermes = new HermesHandler({
            invert: (msg, ctx) => {
                const data = msg.payload.data; // ArrayBuffer arrived
                ctx.transfer(data);
                return { ok: true, result: { data } };
            },
        }, { logger: null });
        servePostMessage(hermes, serverPort);
        const dispatch = createHermesClient(postMessageTransport(clientPort));

        const buf = new ArrayBuffer(128);
        const res = await dispatch({ type: "invert", payload: { data: buf }, transfer: [buf] });

        expect(res.ok).toBe(true);
        expect(clientPort.posted[0].transfer).toEqual([buf]); // request moved out
        expect(serverPort.posted[0].transfer).toEqual([buf]); // response moved back
    });
});
