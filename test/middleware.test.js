import { describe, expect, it, vi } from "vitest";
import { HermesHandler } from "../src/HermesHandler.js";
import { getTransferList } from "../src/internal/transfer.js";

describe("HermesHandler middleware", () => {
    it("keeps middleware context and replies isolated across concurrent dispatches", async () => {
        const order = [];
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        const hermes = new HermesHandler({
            wait: async (msg, ctx) => {
                if (msg.payload === "slow") await gate;
                return { requestId: ctx.requestId, value: msg.payload };
            },
        });

        hermes.use(async (_msg, ctx, next) => {
            order.push("before:" + ctx.requestId);
            const response = await next();
            order.push("after:" + ctx.requestId);
            return response;
        });

        const pending = hermes.dispatch({ type: "wait", requestId: "slow", payload: "slow" });
        const fast = await hermes.dispatch({ type: "wait", requestId: "fast", payload: "fast" });
        release();
        const slow = await pending;

        expect(slow).toEqual({ ok: true, result: { requestId: "slow", value: "slow" }, requestId: "slow" });
        expect(fast).toEqual({ ok: true, result: { requestId: "fast", value: "fast" }, requestId: "fast" });
        expect(order).toEqual(["before:slow", "before:fast", "after:fast", "after:slow"]);
    });

    it("keeps the first response when middleware sends and later rejects", async () => {
        const hermes = new HermesHandler({ ping: () => "handler" }, { logger: null });
        hermes.use(async (_msg, ctx) => {
            ctx.send({ ok: true, result: "middleware" });
            await Promise.reject(new Error("late middleware failure"));
        });

        await expect(hermes.dispatch({ type: "ping", requestId: "middleware-send" }))
            .resolves.toEqual({ ok: true, result: "middleware", requestId: "middleware-send" });
    });

    it("attaches transfer metadata when middleware short-circuits", async () => {
        const bytes = new ArrayBuffer(8);
        const handler = vi.fn(() => "handler");
        const hermes = new HermesHandler({ ping: handler });
        hermes.use((_msg, ctx) => {
            ctx.transfer(bytes);
            return { ok: true, result: "middleware" };
        });

        const response = await hermes.dispatch({ type: "ping" });

        expect(response).toEqual({ ok: true, result: "middleware" });
        expect(getTransferList(response)[0]).toBe(bytes);
        expect(handler).not.toHaveBeenCalled();
    });

    it("accepts transfers from middleware after the handler sends its reply", async () => {
        const first = new ArrayBuffer(8);
        const second = new ArrayBuffer(16);
        const hermes = new HermesHandler({
            ping: (_message, ctx) => {
                ctx.transfer(null, first);
                ctx.send({ ok: true, result: { first, second } });
            },
        });
        hermes.use(async (_msg, ctx, next) => {
            const response = await next();
            ctx.transfer(undefined, second);
            return response;
        });

        const response = await hermes.dispatch({ type: "ping" });

        expect(response).toEqual({ ok: true, result: { first, second } });
        expect(getTransferList(response)).toEqual([first, second]);
    });

    it("preserves correlation when middleware short-circuits before later middleware", async () => {
        const later = vi.fn();
        const handler = vi.fn(() => "handler");
        const hermes = new HermesHandler({ ping: handler });
        hermes.use(() => ({ ok: false, error: "blocked" }));
        hermes.use(later);

        await expect(hermes.dispatch({ type: "ping", requestId: "blocked-request" }))
            .resolves.toEqual({ ok: false, error: "blocked", requestId: "blocked-request" });
        expect(later).not.toHaveBeenCalled();
        expect(handler).not.toHaveBeenCalled();
    });
});
