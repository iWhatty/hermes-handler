import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { HermesHandler } from "hermes-handler";
import { createHermesClient } from "hermes-handler/client";

const WARMUPS = 3;
const SAMPLES = 11;
const BATCH_SIZE = 2_000;
const CONCURRENCY = 32;
const FANOUT = 8;

async function benchmark(name, batch, unit, operations = BATCH_SIZE) {
    const samples = [];
    for (let i = 0; i < WARMUPS + SAMPLES; i++) {
        const started = performance.now();
        await batch();
        const elapsed = performance.now() - started;
        if (i >= WARMUPS) samples.push(elapsed * 1000 / operations);
    }
    samples.sort((left, right) => left - right);
    const median = samples[Math.floor(samples.length / 2)];
    console.log(`${name}: ${median.toFixed(2)} µs/${unit}`);
}

function makeRouter(options) {
    return new HermesHandler({
        add: (message) => message.payload + 1,
    }, { logger: null, ...options });
}

function measureDispatch(name, router) {
    return benchmark(name, async () => {
        for (let i = 0; i < BATCH_SIZE; i++) {
            const reply = await router.dispatch({ type: "add", payload: 2 });
            assert(reply.ok && reply.result === 3, "unexpected dispatch result");
        }
    }, "dispatch");
}

console.log(`Node ${process.version} · median of ${SAMPLES} batches of ${BATCH_SIZE} after ${WARMUPS} warmups`);
await measureDispatch("dispatch/default-timeout", makeRouter());
await measureDispatch("dispatch/with-signal", new HermesHandler({
    add: (message, ctx) => {
        ctx.signal.throwIfAborted();
        return message.payload + 1;
    },
}, { logger: null }));
await measureDispatch("dispatch/timeout-disabled", makeRouter({ timeoutMs: 0 }));
await measureDispatch("dispatch/middleware", makeRouter().use(async (_msg, _ctx, next) => next()));
await measureDispatch("dispatch/diagnostics", new HermesHandler({
    add: () => ({ ok: true, result: 3, info: { elapsed: 1 }, count: 1 }),
}, { logger: null }));

const server = makeRouter();
let receive;
let nextId = 0;
const client = createHermesClient({
    defaultTimeoutMs: 1_000,
    idGen: () => "bench-" + nextId++,
    send: (message) => server.dispatch(message).then(receive),
    subscribe: (handler) => {
        receive = handler;
        return () => { receive = null; };
    },
});

function measureRoundTrips(concurrency) {
    return benchmark(`client/in-memory-roundtrip-${concurrency}`, async () => {
        // Each worker holds at most one pending call. All payloads in the
        // batch are distinct so crossed replies fail the correlation check.
        let next = 0;
        const worker = async () => {
            while (next < BATCH_SIZE) {
                const index = next++;
                const reply = await client({ type: "add", payload: index });
                assert(reply.ok && reply.result === index + 1, "round-trip correlation failed");
            }
        };
        await Promise.all(Array.from({ length: concurrency }, worker));
    }, "request");
}

try {
    await measureRoundTrips(1);
    await measureRoundTrips(CONCURRENCY);

    // Measure the public client's own fanout. Keep only a sequence counter
    // per listener and check it outside the callbacks (which isolate throws).
    const counts = Array(FANOUT).fill(0);
    counts.forEach((_, index) => {
        client.on("notice", (sequence) => {
            counts[index] = counts[index] === sequence ? sequence + 1 : NaN;
        });
    });
    await benchmark(`broadcast/fanout-${FANOUT}`, () => {
        counts.fill(0);
        for (let i = 0; i < BATCH_SIZE; i++) receive({ type: "notice", payload: i });
        assert(counts.every((count) => count === BATCH_SIZE), "broadcast delivery mismatch");
    }, "delivery", BATCH_SIZE * FANOUT);
} finally {
    client.close();
    assert.equal(receive, null, "client did not unsubscribe");
}
