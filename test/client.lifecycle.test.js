import { describe, expect, it, vi } from "vitest";
import { createHermesClient } from "../src/client.js";

function makeHarness(defaultTimeoutMs) {
    const listeners = new Set();
    const sent = [];
    let nextId = 0;
    let unsubscribeCalls = 0;
    const dispatch = createHermesClient({
        defaultTimeoutMs,
        idGen: () => "lifecycle-" + nextId++,
        send: (message) => {
            sent.push(message);
        },
        subscribe: (handler) => {
            listeners.add(handler);
            return () => {
                unsubscribeCalls += 1;
                listeners.delete(handler);
            };
        },
    });

    return {
        dispatch,
        sent,
        emit(message) {
            for (const listener of [...listeners]) listener(message);
        },
        listenerCount: () => listeners.size,
        unsubscribeCalls: () => unsubscribeCalls,
    };
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

async function flushMicrotasks() {
    await Promise.resolve();
    await Promise.resolve();
}

describe("createHermesClient lifecycle races", () => {
    it("settles concurrent success, abort, timeout, and close requests with clean teardown", async () => {
        vi.useFakeTimers();
        try {
            const harness = makeHarness(25);
            const abortController = new AbortController();
            const success = harness.dispatch({ type: "success" });
            const aborted = harness.dispatch({ type: "aborted", signal: abortController.signal });
            const timedOut = harness.dispatch({ type: "timed-out" });
            const closed = harness.dispatch({ type: "closed", timeoutMs: 50 });

            expect(harness.sent).toHaveLength(4);
            expect(vi.getTimerCount()).toBe(4);

            harness.emit({
                ok: true,
                result: "success",
                requestId: harness.sent[0].requestId,
            });
            abortController.abort();

            await expect(success).resolves.toEqual({ ok: true, result: "success" });
            await expect(aborted).resolves.toMatchObject({
                ok: false,
                error: "Aborted",
                info: { aborted: true, requestId: harness.sent[1].requestId },
            });
            expect(vi.getTimerCount()).toBe(2);

            vi.advanceTimersByTime(25);
            await expect(timedOut).resolves.toMatchObject({
                ok: false,
                error: "Hermes client: timeout after 25ms",
                info: { timeout: true, requestId: harness.sent[2].requestId },
            });
            expect(vi.getTimerCount()).toBe(1);

            harness.dispatch.close();
            await expect(closed).resolves.toMatchObject({
                ok: false,
                error: "Hermes client: client is closed",
                info: { closed: true, requestId: harness.sent[3].requestId },
            });
            expect(harness.listenerCount()).toBe(0);
            expect(harness.unsubscribeCalls()).toBe(1);
            expect(vi.getTimerCount()).toBe(0);

            harness.emit({ ok: true, result: "late", requestId: harness.sent[1].requestId });
            harness.emit({ ok: true, result: "late", requestId: harness.sent[2].requestId });
            harness.emit({ ok: true, result: "late", requestId: harness.sent[3].requestId });
            await flushMicrotasks();
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it("keeps a completed response stable across late send rejection and reply races", async () => {
        vi.useFakeTimers();
        try {
            const listeners = new Set();
            const sends = [];
            const pendingSends = new Map();
            let nextId = 0;
            let unsubscribeCalls = 0;
            const dispatch = createHermesClient({
                defaultTimeoutMs: 40,
                idGen: () => "race-" + nextId++,
                send: (message) => {
                    sends.push(message);
                    const send = deferred();
                    pendingSends.set(message.requestId, send);
                    return send.promise;
                },
                subscribe: (handler) => {
                    listeners.add(handler);
                    return () => {
                        unsubscribeCalls += 1;
                        listeners.delete(handler);
                    };
                },
            });
            const emit = (message) => {
                for (const listener of [...listeners]) listener(message);
            };

            const first = dispatch({ type: "first" });
            const second = dispatch({ type: "second" });
            expect(sends).toHaveLength(2);
            expect(vi.getTimerCount()).toBe(2);

            emit({ ok: true, result: "first", requestId: sends[0].requestId });
            pendingSends.get(sends[0].requestId).reject(new Error("late send failure"));
            pendingSends.get(sends[1].requestId).reject(new Error("transport failed"));
            await flushMicrotasks();

            await expect(first).resolves.toEqual({ ok: true, result: "first" });
            await expect(second).resolves.toEqual({
                ok: false,
                error: "Hermes client: send failed (transport failed)",
                info: { requestId: sends[1].requestId, type: "second" },
            });
            expect(vi.getTimerCount()).toBe(0);

            emit({ ok: true, result: "late", requestId: sends[1].requestId });
            dispatch.close();
            expect(unsubscribeCalls).toBe(1);
            expect(listeners.size).toBe(0);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });
});
