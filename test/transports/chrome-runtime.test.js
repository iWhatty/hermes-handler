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
        const listeners = new Set();
        const setupError = new Error("listener setup failed");
        let failNextAdd = true;
        const runtime = {
            runtime: {
                onMessage: {
                    addListener: (listener) => {
                        if (failNextAdd) {
                            failNextAdd = false;
                            throw setupError;
                        }
                        listeners.add(listener);
                    },
                    removeListener: (listener) => listeners.delete(listener),
                },
                sendMessage: () => {},
            },
            _fanout: (message) => {
                for (const listener of listeners) listener(message);
            },
        };
        const transport = chromeRuntimeTransport({ runtime });
        const staleHandler = vi.fn();

        expect(() => transport.subscribe(staleHandler)).toThrow(setupError);
        expect(listeners.size).toBe(0);

        const activeHandler = vi.fn();
        const unsubscribe = transport.subscribe(activeHandler);
        runtime._fanout({ type: "ping" });

        expect(staleHandler).not.toHaveBeenCalled();
        expect(activeHandler).toHaveBeenCalledTimes(1);
        unsubscribe();
        expect(listeners.size).toBe(0);
    });

    it("throws when no runtime is available", () => {
        expect(() => chromeRuntimeTransport({ runtime: null })).toThrow(/runtime/);
    });
});
