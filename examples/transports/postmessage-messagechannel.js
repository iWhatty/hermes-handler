import { HermesHandler } from "hermes-handler";
import { createHermesClient } from "hermes-handler/client";
import {
  postMessageTransport,
  servePostMessage,
} from "hermes-handler/transports/postmessage";

const { port1: serverPort, port2: clientPort } = new MessageChannel();
let remoteRuns = 0;
const hermes = new HermesHandler({
  ping: () => "pong",
  increment: () => ++remoteRuns,
  count: () => remoteRuns,
});
const stop = servePostMessage(hermes, serverPort);
const dispatch = createHermesClient({
  ...postMessageTransport(clientPort),
  defaultTimeoutMs: 1_000,
});

try {
  const ping = await dispatch({ type: "ping" });
  if (!ping.ok || ping.result !== "pong") throw new Error("ping failed");

  const controller = new AbortController();
  const pending = dispatch({ type: "increment", signal: controller.signal });
  controller.abort(); // The request has already been posted to the other port.
  const localAbort = await pending;
  if (localAbort.ok || localAbort.error !== "Aborted") throw new Error("abort failed");

  // The port delivers messages in order. Ask the server what happened to the
  // previous request even though the client stopped waiting for its reply.
  const count = await dispatch({ type: "count" });
  if (!count.ok || count.result !== 1) throw new Error("expected one increment");

  dispatch.close();
  const afterClose = await dispatch({ type: "ping" });
  if (afterClose.ok || !afterClose.info?.closed) throw new Error("close failed");

  console.log("MessageChannel example passed");
  console.log("ping result:", ping.result);
  console.log("local abort:", localAbort.error);
  console.log("remote work completed:", count.result);
  console.log("closed dispatch:", afterClose.error);
} finally {
  dispatch.close();
  stop();
  clientPort.close();
  serverPort.close();
}
