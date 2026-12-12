import { getEventListeners } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { createHermesClient } from "../src/client.js";

afterEach(() => vi.useRealTimers());

it("releases timers and abort listeners across overlapping requests and late replies", async () => {
    vi.useFakeTimers();
    const unsubscribe = vi.fn();
    let deliver;
    const sent = [];
    const client = createHermesClient({
        send: (message) => { sent.push(message); },
        subscribe: (handler) => { deliver = handler; return unsubscribe; },
    });

    // Interleave all four outcomes on one client, then settle replies in reverse.
    const outcomes = ["reply", "abort", "timeout", "close"];
    const controllers = Array.from({ length: 256 }, () => new AbortController());
    const requests = controllers.map(({ signal }, index) => {
        const type = outcomes[index % outcomes.length];
        return client({ type, signal, timeoutMs: type === "timeout" ? 10 : 100 });
    });
    expect(sent).toHaveLength(requests.length);
    expect(vi.getTimerCount()).toBe(requests.length);

    for (let i = sent.length - 1; i >= 0; i--) {
        const { type, requestId } = sent[i];
        if (type === "reply") deliver({ requestId, ok: true, result: i });
        if (type === "abort") controllers[i].abort();
    }
    vi.advanceTimersByTime(10);
    expect(vi.getTimerCount()).toBe(requests.length / 4);

    const readLateReply = vi.fn();
    for (const { type, requestId } of sent) {
        if (type !== "close") deliver({ requestId, get ok() { return readLateReply(); } });
    }
    expect(readLateReply).not.toHaveBeenCalled();
    client.close();
    client.close();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);

    const flags = { abort: "aborted", timeout: "timeout", close: "closed" };
    const replies = await Promise.all(requests);
    replies.forEach((reply, i) => {
        const { type, requestId } = sent[i];
        if (type === "reply") expect(reply).toEqual({ ok: true, result: i });
        else expect(reply).toMatchObject({ ok: false, info: { requestId, [flags[type]]: true } });
        expect(getEventListeners(controllers[i].signal, "abort")).toHaveLength(0);
    });
});

it("keeps late send rejections separate from active failures", async () => {
    vi.useFakeTimers();
    let deliver;
    const sends = [];
    const client = createHermesClient({
        send: ({ requestId }) => new Promise((_, reject) => sends.push({ requestId, reject })),
        subscribe: (handler) => { deliver = handler; return () => {}; },
    });
    const first = client({ type: "first" });
    const second = client({ type: "second" });
    deliver({ requestId: sends[0].requestId, ok: true, result: "first" });
    sends[0].reject(new Error("late failure"));
    sends[1].reject(new Error("transport failed"));

    await expect(first).resolves.toEqual({ ok: true, result: "first" });
    await expect(second).resolves.toEqual({
        ok: false,
        error: "Hermes client: send failed (transport failed)",
        info: { requestId: sends[1].requestId, type: "second" },
    });
    expect(vi.getTimerCount()).toBe(0);
    client.close();
});
