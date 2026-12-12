import { HermesHandler } from "hermes-handler";
import { createHermesClient } from "hermes-handler/client";
import {
  postMessageTransport,
  servePostMessage,
} from "hermes-handler/transports/postmessage";

const { port1: serverPort, port2: clientPort } = new MessageChannel();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let remoteRuns = 0;
let remoteFinished;
const finished = new Promise((resolve) => { remoteFinished = resolve; });
const hermes = new HermesHandler({
  ping: () => "pong",
  slow: async () => {
    remoteRuns += 1;
    await wait(25);
    remoteFinished();
    return "remote work finished";
  },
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
  const pending = dispatch({ type: "slow", signal: controller.signal });
  setTimeout(() => controller.abort(), 0);
  const localAbort = await pending;
  if (localAbort.ok || localAbort.error !== "Aborted") throw new Error("abort failed");

  // Abort stops this client waiting. It does not cancel the handler already
  // running on the other port. A real app needs its own cancel message.
  await finished;
  if (remoteRuns !== 1) throw new Error("remote work did not finish once");

  dispatch.close();
  const afterClose = await dispatch({ type: "ping" });
  if (afterClose.ok || !afterClose.info?.closed) throw new Error("close failed");

  console.log("MessageChannel example passed");
  console.log("ping result:", ping.result);
  console.log("local abort:", localAbort.error);
  console.log("remote work completed:", remoteRuns);
  console.log("closed dispatch:", afterClose.error);
} finally {
  dispatch.close();
  stop();
  clientPort.close();
  serverPort.close();
}
