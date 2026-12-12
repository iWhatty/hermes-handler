import { describe, expect, it, vi } from "vitest";
import { HermesHandler } from "../src/HermesHandler.js";
import { getTransferList } from "../src/internal/transfer.js";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("HermesHandler middleware", () => {
    it("keeps middleware context and replies isolated across concurrent dispatches", async () => {
        const order = [];
        const hermes = new HermesHandler({
            wait: async (msg, ctx) => {
                await wait(msg.payload.delay);
                return { requestId: ctx.requestId, value: msg.payload.value };
            },
        });

        hermes.use(async (_msg, ctx, next) => {
            order.push("before:" + ctx.requestId);
            const response = await next();
            order.push("after:" + ctx.requestId);
            return response;
        });

        const [slow, fast] = await Promise.all([
            hermes.dispatch({ type: "wait", requestId: "slow", payload: { delay: 20, value: "slow" } }),
            hermes.dispatch({ type: "wait", requestId: "fast", payload: { delay: 1, value: "fast" } }),
        ]);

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
        expect(getTransferList(response)).toEqual([bytes]);
        expect(handler).not.toHaveBeenCalled();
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
