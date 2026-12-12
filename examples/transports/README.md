# Transport Examples

These dependency-free ESM examples use published HermesHandler subpaths:

- `postmessage-worker-main.js` + `postmessage-worker-server.js`: browser Worker request/reply, timeouts, transfer lists, and cleanup.
- [MessageChannel sample](postmessage-messagechannel.js) shows request and
  reply, local abort, a follow-up request and teardown on Node.js 18+.
- `chrome-client.js` + `chrome-background.js`: Chrome client/router listener ownership.
- `broadcast-peer.js`: an explicitly owned BroadcastChannel responder and client.

They are small integration sketches. Apply application-specific origin checks, authorization, logging, and lifecycle ownership before production use. See [`docs/TRANSPORTS.md`](../../docs/TRANSPORTS.md).

## Run the browser Worker example

Copy [the main module](postmessage-worker-main.js) and [the Worker module](postmessage-worker-server.js)
into the same directory in your app. Use a bundler or dev server that resolves
`hermes-handler` imports in both modules and handles module Worker URLs.
Load the main module from a page served over HTTP(S).

```html
<script type="module" src="./postmessage-worker-main.js"></script>
```

The page logs `received 1024 bytes` after the Worker returns the transferred
buffer. The main module then closes the client and terminates the Worker.
If a long-lived Worker swaps routers, call the unsubscribe function returned
by `servePostMessage` before installing the next router.

## Worker troubleshooting

- **Unresolved package imports.** Check that the bundler processes the Worker
  entry as well as the page. A page import map alone won't resolve Worker imports.
- **Timeouts.** Check the console for module-load or cross-origin errors and
  confirm the main thread passes the `Worker` object to `postMessageTransport`.
- **`DataCloneError`.** Check for uncloneable values and detached buffers.
  After a transfer, the original buffer has zero length. Use the returned
  buffer for the next request.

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
