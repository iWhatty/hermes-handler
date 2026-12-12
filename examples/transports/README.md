# Transport Examples

These dependency-free ESM examples use published HermesHandler subpaths:

- `postmessage-worker-main.js` + `postmessage-worker-server.js`: Worker request/reply, timeouts, transfer lists, and cleanup.
- [MessageChannel sample](postmessage-messagechannel.js) shows request and
  reply, local abort, a follow-up request and teardown on Node.js 18+.
- `chrome-client.js` + `chrome-background.js`: Chrome client/router listener ownership.
- `broadcast-peer.js`: an explicitly owned BroadcastChannel responder and client.

They are small integration sketches. Apply application-specific origin checks, authorization, logging, and lifecycle ownership before production use. See [`docs/TRANSPORTS.md`](../../docs/TRANSPORTS.md).

## Run the MessageChannel sample

Build the package, then run the sample from the repository root.

```sh
corepack pnpm run build
node examples/transports/postmessage-messagechannel.js
```

The last three lines show what happens after abort and shutdown.

```text
MessageChannel example passed
ping result: pong
local abort: Aborted
remote work completed: 1
closed dispatch: Hermes client: client is closed
```

The local abort only stops the caller waiting for a response. The remote
handler still finishes, so applications that need remote cancellation must
define and send their own cancellation message.
