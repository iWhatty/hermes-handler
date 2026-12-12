import { performance } from "node:perf_hooks";
import { HermesHandler } from "hermes-handler";
import { createHermesClient } from "hermes-handler/client";

const WARMUPS = 3;
const SAMPLES = 11;
const BATCH_SIZE = 2_000;
const CONCURRENCY = 32;
const FANOUT = 8;

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

/**
 * Run a bounded number of async operations without creating an unbounded
 * number of in-flight requests.
 * @param {number} count
 * @param {number} limit
 * @param {(index: number) => Promise<unknown>} operation
 * @returns {Promise<unknown[]>}
 */
async function mapConcurrent(count, limit, operation) {
    const results = new Array(count);
    let next = 0;
    const worker = async () => {
        while (true) {
            const index = next;
            next += 1;
            if (index >= count) return;
            results[index] = await operation(index);
        }
    };
    await Promise.all(Array.from({ length: Math.min(count, limit) }, worker));
    return results;
}

/**
 * @param {string} name
 * @param {() => Promise<void>} operation
 * @param {number} operationsPerBatch
 * @param {string} unit
 */
async function benchmark(name, operation, operationsPerBatch, unit) {
    await operation();
    const samples = [];
    for (let index = 0; index < WARMUPS + SAMPLES; index += 1) {
        const started = performance.now();
        await operation();
        const elapsed = performance.now() - started;
        if (index >= WARMUPS) samples.push(elapsed * 1000 / operationsPerBatch);
    }
    samples.sort((left, right) => left - right);
    const median = samples[Math.floor(samples.length / 2)];
    console.log(name + ": " + median.toFixed(2) + " " + unit);
}

function makeRouter(options = {}) {
    return new HermesHandler({
        add: (message) => message.payload + 1,
    }, { logger: null, ...options });
}

async function serialDispatchBatch(router, expected) {
    for (let index = 0; index < BATCH_SIZE; index += 1) {
        const reply = await router.dispatch({ type: "add", payload: expected - 1 });
        assert(reply.ok && reply.result === expected, "dispatch returned an unexpected response");
    }
}

console.log("Node " + process.version + " · median of " + SAMPLES + " batches after " + WARMUPS + " warmups");

const defaultRouter = makeRouter();
await benchmark(
    "dispatch/default-timeout",
    () => serialDispatchBatch(defaultRouter, 3),
    BATCH_SIZE,
    "µs/dispatch",
);

const timeoutDisabled = makeRouter({ timeoutMs: 0 });
await benchmark(
    "dispatch/timeout-disabled",
    () => serialDispatchBatch(timeoutDisabled, 3),
    BATCH_SIZE,
    "µs/dispatch",
);

const middleware = makeRouter();
middleware.use(async (_message, _context, next) => next());
await benchmark(
    "dispatch/middleware",
    () => serialDispatchBatch(middleware, 3),
    BATCH_SIZE,
    "µs/dispatch",
);

const diagnostics = new HermesHandler({
    add: () => ({ ok: true, result: 3, info: { elapsed: 1 }, count: 1 }),
}, { logger: null });
await benchmark(
    "dispatch/diagnostics",
    async () => {
        for (let index = 0; index < BATCH_SIZE; index += 1) {
            const reply = await diagnostics.dispatch({ type: "add" });
            assert(reply.ok && reply.result === 3, "diagnostic dispatch returned an unexpected response");
        }
    },
    BATCH_SIZE,
    "µs/dispatch",
);

const server = new HermesHandler({
    add: (message) => ({ value: message.payload, requestId: message.requestId }),
}, { logger: null });
let receive;
let nextId = 0;
const client = createHermesClient({
    defaultTimeoutMs: 1_000,
    idGen: () => "bench-" + nextId++,
    send: (message) => server.dispatch(message).then((reply) => receive(reply)),
    subscribe: (handler) => {
        receive = handler;
        return () => { receive = null; };
    },
});

try {
    await benchmark(
        "client/in-memory-roundtrip-" + CONCURRENCY + "-concurrent",
        async () => {
            const replies = await mapConcurrent(BATCH_SIZE, CONCURRENCY, (index) =>
                client({ type: "add", payload: index }));
            const ids = new Set();
            replies.forEach((reply, index) => {
                assert(
                    reply.ok &&
                    reply.result?.value === index &&
                    typeof reply.result.requestId === "string",
                    "round-trip correlation or payload mismatch",
                );
                ids.add(reply.result.requestId);
            });
            assert(ids.size === BATCH_SIZE, "round-trip request IDs were not unique");
        },
        BATCH_SIZE,
        "µs/request",
    );
} finally {
    client.close();
    assert(receive === null, "round-trip client did not unsubscribe");
}

const subscribers = new Set();
const listeners = Array.from({ length: FANOUT }, () => []);
const broadcastClients = listeners.map((received) => {
    const broadcastClient = createHermesClient({
        send: () => {},
        subscribe: (handler) => {
            subscribers.add(handler);
            return () => subscribers.delete(handler);
        },
    });
    broadcastClient.on("notice", (payload) => received.push(payload));
    return broadcastClient;
});

try {
    await benchmark(
        "broadcast/fanout-" + FANOUT,
        async () => {
            const sequence = listeners[0].length;
            for (let index = 0; index < BATCH_SIZE; index += 1) {
                const message = { type: "notice", payload: { sequence: sequence + index } };
                for (const handler of subscribers) handler(message);
            }
            listeners.forEach((received, subscriber) => {
                assert(
                    received.length === sequence + BATCH_SIZE &&
                    received.slice(sequence).every((payload, index) => payload.sequence === sequence + index),
                    "broadcast delivery mismatch for subscriber " + subscriber,
                );
            });
        },
        BATCH_SIZE * FANOUT,
        "µs/delivery",
    );
} finally {
    broadcastClients.forEach((broadcastClient) => broadcastClient.close());
    assert(subscribers.size === 0, "broadcast clients did not unsubscribe");
}
