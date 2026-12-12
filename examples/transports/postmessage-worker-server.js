import { HermesHandler } from "hermes-handler";
import { servePostMessage } from "hermes-handler/transports/postmessage";

const hermes = new HermesHandler({
  "bytes.echo": (message, ctx) => {
    ctx.transfer(message.payload.bytes);
    return { ok: true, result: message.payload };
  },
  "telemetry.record": (message) => {
    console.log(message.payload);
    return { ok: true };
  },
});

// A dedicated Worker can rely on termination to release this listener. Keep
// the returned unsubscribe function if this global will serve another router
// before it terminates.
const unsubscribe = servePostMessage(hermes, self);
void unsubscribe;
