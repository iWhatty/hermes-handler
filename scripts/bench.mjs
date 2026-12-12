import { performance } from "node:perf_hooks";
import { HermesHandler } from "hermes-handler";
import { createHermesClient } from "hermes-handler/client";

const WARMUPS = 3;
const SAMPLES = 11;
const BATCH_SIZE = 2000;

function assertReply(reply, expected) {
    if (!reply || reply.ok !== true || reply.result !== expected) {
        throw new Error("Benchmark operation returned an unexpected response: " + JSON.stringify(reply));
    }
}

async function benchmark(name, operation, expected) {
    assertReply(await operation(), expected);
    const samples = [];
    for (let index = 0; index < WARMUPS + SAMPLES; index += 1) {
        let reply;
        const started = performance.now();
        for (let i = 0; i < BATCH_SIZE; i++) reply = await operation();
        const elapsed = performance.now() - started;
        assertReply(reply, expected);
        if (index >= WARMUPS) samples.push(elapsed * 1000 / BATCH_SIZE);
    }

    samples.sort((left, right) => left - right);
    const median = samples[Math.floor(samples.length / 2)];
    console.log(`${name}: ${median.toFixed(2)} µs/op`);
}

function makeRouter(options) {
    return new HermesHandler({
        add: (message) => message.payload + 1,
    }, { logger: null, ...options });
}

console.log(`Node ${process.version} · median of ${SAMPLES} batches of ${BATCH_SIZE} operations`);
const defaultRouter = makeRouter();
await benchmark(
    "dispatch/default-timeout",
    () => defaultRouter.dispatch({ type: "add", payload: 2 }),
    3,
);

const timeoutDisabled = makeRouter({ timeoutMs: 0 });
await benchmark(
    "dispatch/timeout-disabled",
    () => timeoutDisabled.dispatch({ type: "add", payload: 2 }),
    3,
);

const middleware = makeRouter();
middleware.use(async (_message, _context, next) => next());
await benchmark(
    "dispatch/middleware",
    () => middleware.dispatch({ type: "add", payload: 2 }),
    3,
);

const diagnostics = new HermesHandler({
    add: () => ({ ok: true, result: 3, info: { elapsed: 1 }, count: 1 }),
}, { logger: null });
await benchmark("dispatch/diagnostics", () => diagnostics.dispatch({ type: "add" }), 3);

const server = makeRouter();
let receive;
let nextId = 0;
const client = createHermesClient({
    defaultTimeoutMs: 1000,
    idGen: () => "bench-" + nextId++,
    send: (message) => server.dispatch(message).then(receive),
    subscribe: (handler) => {
        receive = handler;
        return () => { receive = null; };
    },
});
try {
    await benchmark("client/in-memory-roundtrip", () => client({ type: "add", payload: 2 }), 3);
} finally {
    client.close();
}
