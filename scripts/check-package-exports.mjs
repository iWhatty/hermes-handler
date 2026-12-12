import assert from "node:assert/strict";
import { HermesHandler, createHermesClient } from "hermes-handler";
import { createHermesClient as clientFactory } from "hermes-handler/client";
import { defineBoundary, createGuard } from "hermes-handler/guard";

assert.equal(createHermesClient, clientFactory, "Root and client must share the same factory");

// Exercise the same result shapes that StrictRoutes describes, using only
// public imports. This runs against both the build and the isolated tarball.
const boundary = defineBoundary("consumer", ["plain", "explicit", "shorthand", "failed"]);
const router = new HermesHandler(boundary.pair({
    plain: () => ({ count: 1 }),
    explicit: async () => ({ ok: true, result: { count: 2 } }),
    shorthand: () => ({ ok: true, count: 3, info: { source: "test" } }),
    failed: () => ({ ok: false, error: "missing" }),
}));
router.use(createGuard(boundary, () => "page").middleware);

let receive;
const client = clientFactory({
    send: (message) => router.dispatch(message).then(receive),
    subscribe: (handler) => {
        receive = handler;
        return () => { receive = null; };
    },
});
try {
    assert.deepEqual(await client({ type: "plain" }), { ok: true, result: { count: 1 } });
    assert.deepEqual(await client({ type: "explicit" }), { ok: true, result: { count: 2 } });
    assert.deepEqual(await client({ type: "shorthand" }), {
        ok: true, result: { count: 3 }, info: { source: "test" },
    });
    assert.deepEqual(await client({ type: "failed" }), { ok: false, error: "missing" });
} finally {
    client.close();
}
assert.equal(receive, null);
