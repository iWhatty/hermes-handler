import { describe, it, expect, vi } from "vitest";
import { createHermesClient } from "../../src/client.js";
import { chromeRuntimeTransport } from "../../src/transports/chrome-runtime.js";

function makeFakeRuntime() {
    const listeners = new Set();
    return {
        runtime: {
            onMessage: {
                addListener: (fn) => listeners.add(fn),
                removeListener: (fn) => listeners.delete(fn),
            },
            sendMessage: (msg) => {
                // Simulate the runtime callback: feed the message back to all
                // subscribed handlers (which is how chrome.runtime works under
                // promise-returning Manifest V3).
                return Promise.resolve({ ok: true, result: "echo:" + msg.type, requestId: msg.requestId });
            },
        },
        _fanout: (responseLike) => {
            for (const l of listeners) l(responseLike);
        },
        _listenerCount: () => listeners.size,
    };
}

describe("chromeRuntimeTransport", () => {
    it("uses runtime.sendMessage by default and routes responses to subscribers", async () => {
        const runtime = makeFakeRuntime();
        const transport = chromeRuntimeTransport({ runtime });

        const received = [];
        transport.subscribe((msg) => received.push(msg));

        transport.send({ type: "ping", requestId: "r1" });
        await new Promise((r) => setTimeout(r, 0));

        expect(received).toEqual([{ ok: true, result: "echo:ping", requestId: "r1" }]);
    });

    it.each([0, 42])("uses tabs.sendMessage when tabId %s is supplied", async (tabId) => {
        const sent = [];
        const runtime = {
            runtime: { onMessage: { addListener: () => {}, removeListener: () => {} }, sendMessage: () => {} },
            tabs: { sendMessage: (tabId, msg) => { sent.push([tabId, msg]); return Promise.resolve(); } },
        };

        const transport = chromeRuntimeTransport({ tabId, runtime });
        transport.send({ type: "go", requestId: "r" });
        await new Promise((r) => setTimeout(r, 0));

        expect(sent).toEqual([[tabId, { type: "go", requestId: "r" }]]);
    });

    it("does not fall back to runtime.sendMessage when a tab transport is unavailable", async () => {
        const runtime = makeFakeRuntime();
        const runtimeSend = vi.spyOn(runtime.runtime, "sendMessage");
        const dispatch = createHermesClient({
            ...chromeRuntimeTransport({ tabId: 42, runtime }),
            idGen: () => "go-42",
        });

        const response = await dispatch({ type: "go" });
        dispatch.close();

        expect(runtimeSend).not.toHaveBeenCalled();
        expect(response).toMatchObject({
            ok: false,
            error: "Hermes client: send failed (chromeRuntimeTransport: tabs.sendMessage is unavailable for tabId)",
            info: { requestId: "go-42", type: "go" },
        });
    });

    it.each([
        ["a synchronous throw", () => { throw new Error("runtime unavailable"); }],
        ["a rejected Promise", () => Promise.reject(new Error("no receiving end"))],
        ["a rejection that cannot be stringified", () => Promise.reject(Object.create(null))],
    ])("turns %s into a correlated client error envelope", async (_description, sendMessage) => {
        const runtime = {
            runtime: {
                onMessage: { addListener: () => {}, removeListener: () => {} },
                sendMessage,
            },
        };
        const dispatch = createHermesClient({
            ...chromeRuntimeTransport({ runtime }),
            defaultTimeoutMs: 0,
        });

        const response = await dispatch({ type: "ping" });
        dispatch.close();

        expect(response).toMatchObject({
            ok: false,
            error: expect.stringMatching(/send failed/),
            info: { type: "ping" },
        });
    });

    it("keeps a mismatched reply from settling another pending request", async () => {
        const runtime = makeFakeRuntime();
        runtime.runtime.sendMessage = async ({ type }) => ({
            ok: true, requestId: "second", result: type,
        });
        const ids = ["first", "second"];
        const dispatch = createHermesClient({
            ...chromeRuntimeTransport({ runtime }),
            idGen: () => ids.shift(),
            defaultTimeoutMs: 250,
        });
        const [bad, good] = await Promise.all([dispatch({ type: "a" }), dispatch({ type: "b" })]);
        dispatch.close();
        expect(good).toEqual({ ok: true, result: "b" });
        expect(bad).toMatchObject({
            ok: false, error: expect.stringContaining("requestId"), info: { requestId: "first" },
        });
    });

    it.each([
        undefined,
        null,
        { type: "notice", payload: "unexpected" },
        { get requestId() { throw new Error("unreadable"); } },
    ])("settles unusable direct tab replies without broadcasting (case %#)", async (reply) => {
        const runtime = makeFakeRuntime();
        runtime.tabs = { sendMessage: async () => reply };
        const dispatch = createHermesClient({
            ...chromeRuntimeTransport({ runtime, tabId: 0 }),
            idGen: () => "tab",
            defaultTimeoutMs: 250,
        });
        const notice = vi.fn();
        dispatch.on("notice", notice);
        const result = await dispatch({ type: "ping" });
        dispatch.close();
        expect(notice).not.toHaveBeenCalled();
        expect(result).toMatchObject({
            ok: false, error: expect.stringContaining("requestId"), info: { requestId: "tab", type: "ping" },
        });
    });

    it("does not deliver a direct reply for a fire-and-forget send", async () => {
        const runtime = makeFakeRuntime();
        runtime.runtime.sendMessage = async () => ({ type: "notice" });
        const transport = chromeRuntimeTransport({ runtime });
        const handler = vi.fn();
        const stop = transport.subscribe(handler);
        transport.send({ type: "ping" });
        await Promise.resolve();
        expect(handler).not.toHaveBeenCalled();
        runtime._fanout({ type: "notice" });
        expect(handler).toHaveBeenCalledOnce();
        stop();
    });

    it("does not fan out failures from uncorrelated raw sends", async () => {
        const runtime = {
            runtime: {
                onMessage: { addListener: () => {}, removeListener: () => {} },
                sendMessage: () => Promise.reject(new Error("no receiving end")),
            },
        };
        const transport = chromeRuntimeTransport({ runtime });
        const received = [];
        transport.subscribe((msg) => received.push(msg));

        transport.send({ type: "ping" });
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(received).toEqual([]);
    });

    it("detaches after the last unsubscribe and reattaches on a later subscription", () => {
        const runtime = makeFakeRuntime();
        const transport = chromeRuntimeTransport({ runtime });
        const first = transport.subscribe(() => {});
        const second = transport.subscribe(() => {});

        expect(runtime._listenerCount()).toBe(1);
        first();
        first();
        expect(runtime._listenerCount()).toBe(1);
        second();
        expect(runtime._listenerCount()).toBe(0);

        const third = transport.subscribe(() => {});
        expect(runtime._listenerCount()).toBe(1);
        third();
        expect(runtime._listenerCount()).toBe(0);
    });

    it("rolls back a failed listener attachment before a later subscription", () => {
        const runtime = makeFakeRuntime();
        const setupError = new Error("listener setup failed");
        const events = runtime.runtime.onMessage;
        const { addListener, removeListener } = events;
        vi.spyOn(events, "addListener").mockImplementationOnce((listener) => {
            addListener(listener);
            throw setupError;
        });
        vi.spyOn(events, "removeListener").mockImplementationOnce((listener) => {
            removeListener(listener);
            throw new Error("rollback failed");
        });
        const transport = chromeRuntimeTransport({ runtime });
        const staleHandler = vi.fn();

        expect(() => transport.subscribe(staleHandler)).toThrow(setupError);
        expect(runtime._listenerCount()).toBe(0);

        const activeHandler = vi.fn();
        const unsubscribe = transport.subscribe(activeHandler);
        runtime._fanout({ type: "ping" });

        expect(staleHandler).not.toHaveBeenCalled();
        expect(activeHandler).toHaveBeenCalledTimes(1);
        unsubscribe();
        expect(runtime._listenerCount()).toBe(0);
    });

    it("reattaches after the runtime removes a listener and then throws", () => {
        const runtime = makeFakeRuntime();
        const events = runtime.runtime.onMessage;
        const { removeListener } = events;
        vi.spyOn(events, "removeListener").mockImplementationOnce((listener) => {
            removeListener(listener);
            throw new Error("runtime closed");
        });
        const transport = chromeRuntimeTransport({ runtime });
        const unsubscribe = transport.subscribe(() => {});
        expect(unsubscribe).toThrow("runtime closed");

        const next = vi.fn();
        const stop = transport.subscribe(next);
        runtime._fanout({ type: "ping" });
        expect(next).toHaveBeenCalledTimes(1);
        stop();
    });

    it("does not deliver the same message to new subscribers during fanout", () => {
        const runtime = makeFakeRuntime();
        const transport = chromeRuntimeTransport({ runtime });
        const next = vi.fn();
        const stop = transport.subscribe(() => transport.subscribe(next));
        runtime._fanout({ type: "ping" });
        stop();
        expect(next).not.toHaveBeenCalled();
        runtime._fanout({ type: "pong" });
        expect(next).toHaveBeenCalledWith({ type: "pong" });
    });

    it("throws when no runtime is available", () => {
        expect(() => chromeRuntimeTransport({ runtime: null })).toThrow(/runtime/);
    });
});
