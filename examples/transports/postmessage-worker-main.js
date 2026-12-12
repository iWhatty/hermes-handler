import { createHermesClient } from "hermes-handler/client";
import { postMessageTransport } from "hermes-handler/transports/postmessage";

const worker = new Worker(new URL("./postmessage-worker-server.js", import.meta.url), {
  type: "module",
});
const transport = postMessageTransport(worker);
const dispatch = createHermesClient({ ...transport, defaultTimeoutMs: 5_000 });

try {
  // Fire-and-forget: send directly when no response is needed. The awaited
  // request below keeps this example's Worker alive while telemetry is queued.
  transport.send({ type: "telemetry.record", payload: { event: "started" } });

  // The buffer moves to the Worker and is detached here. The Worker transfers
  // it back in the response, so use response.result.bytes after this call.
  const bytes = new ArrayBuffer(1024);
  const response = await dispatch({
    type: "bytes.echo",
    payload: { bytes },
    transfer: [bytes],
    timeoutMs: 2_000,
  });

  if (!response.ok) console.error(response.error, response.info);
  else console.log(`received ${response.result.bytes.byteLength} bytes`);
} finally {
  // close() releases Hermes subscriptions; terminating the Worker releases
  // the worker global and the servePostMessage listener it owns.
  dispatch.close();
  worker.terminate();
}
