import { performance } from "node:perf_hooks";
import { HermesHandler } from "hermes-handler";
import { createHermesClient } from "hermes-handler/client";

const WARMUPS = 20;
const SAMPLES = 100;

function assertReply(reply, expected) {
    if (!reply || reply.ok !== true || reply.result !== expected) {
        throw new Error("Benchmark operation returned an unexpected response: " + JSON.stringify(reply));
    }
}

async function benchmark(name, operation, expected) {
    for (let index = 0; index < WARMUPS; index += 1) {
        assertReply(await operation(), expected);
    }

    const samples = [];
    for (let index = 0; index < SAMPLES; index += 1) {
        const started = performance.now();
        const reply = await operation();
        const elapsed = performance.now() - started;
        assertReply(reply, expected);
        samples.push(elapsed);
    }

    samples.sort((left, right) => left - right);
    const middle = Math.floor(samples.length / 2);
    const median = samples.length % 2 === 0
        ? (samples[middle - 1] + samples[middle]) / 2
        : samples[middle];
    return { name, medianMs: median, samples: samples.length };
}

function makeRouter(options) {
    return new HermesHandler({
        add: (message) => message.payload + 1,
    }, { logger: null, ...options });
}

const results = [];
const defaultRouter = makeRouter();
results.push(await benchmark(
    "dispatch/default-timeout",
    () => defaultRouter.dispatch({ type: "add", payload: 2 }),
    3,
));

const timeoutDisabled = makeRouter({ timeoutMs: 0 });
results.push(await benchmark(
    "dispatch/timeout-disabled",
    () => timeoutDisabled.dispatch({ type: "add", payload: 2 }),
    3,
));

const middleware = makeRouter();
middleware.use(async (_message, _context, next) => next());
results.push(await benchmark(
    "dispatch/middleware",
    () => middleware.dispatch({ type: "add", payload: 2 }),
    3,
));

const server = makeRouter();
let receive;
let nextId = 0;
const client = createHermesClient({
    defaultTimeoutMs: 1000,
    idGen: () => "bench-" + nextId++,
    send: (message) => {
        void server.dispatch(message).then((reply) => {
            receive?.({ ...reply, requestId: message.requestId });
        });
    },
    subscribe: (handler) => {
        receive = handler;
        return () => { receive = null; };
    },
});
results.push(await benchmark(
    "client/in-memory-roundtrip",
    () => client({ type: "add", payload: 2 }),
    3,
));
client.close();

for (const result of results) {
    console.log(
        result.name + ": median " + result.medianMs.toFixed(3) +
        " ms (" + result.samples + " samples)",
    );
}
