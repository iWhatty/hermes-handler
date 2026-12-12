# Transport Examples

These dependency-free ESM examples use published HermesHandler subpaths:

- `postmessage-worker-main.js` + `postmessage-worker-server.js`: browser Worker request/reply, timeouts, transfer lists, and cleanup.
- [MessageChannel sample](postmessage-messagechannel.js) shows request and
  reply, local abort, a follow-up request and teardown on Node.js 18+.
- `chrome-client.js` + `chrome-background.js`: Chrome client/router listener ownership.
- `broadcast-peer.js`: an explicitly owned BroadcastChannel responder and client.

They are small integration sketches. Apply application-specific origin checks, authorization, logging, and lifecycle ownership before production use. See [`docs/TRANSPORTS.md`](../../docs/TRANSPORTS.md).

## Run the browser Worker example

The Worker pair is browser-facing ESM, not a Node command-line sample. Use a
bundler or dev server that can resolve the `hermes-handler/*` package imports
and preserve `new URL("./postmessage-worker-server.js", import.meta.url)` as a
module Worker asset. Vite, Rollup and webpack support this pattern with their
normal Worker configuration. Serve the page over HTTP(S); do not open it with
`file:` URLs.

```js
// The main module owns both the client subscription and Worker.
const worker = new Worker(new URL("./postmessage-worker-server.js", import.meta.url), {
  type: "module",
});
```

The server module is bundled as the Worker entry and calls
`servePostMessage(hermes, self)`. A dedicated Worker needs no explicit server
unsubscribe before `worker.terminate()`. If a long-lived Worker swaps routers,
retain and call the returned unsubscribe function first.

## Worker troubleshooting

- **`Failed to resolve module specifier "hermes-handler/..."`:** run the
  example through a bundler/dev server, or configure an import map that points
  each public subpath at the built package. A browser cannot resolve a bare npm
  specifier from a raw HTML file.
- **Worker starts but requests time out:** check the browser console for a
  module-load or cross-origin error, confirm the Worker URL is emitted as a
  module asset, and make sure the main thread passes the `Worker` object (not
  the URL) to `postMessageTransport`.
- **`DataCloneError` or a zero-length input buffer:** every transferable moves
  ownership. Do not read or transfer the original `ArrayBuffer` again after
  `dispatch()`; use the returned buffer or create a new one. The handler can
  transfer a response value with `ctx.transfer(...)`.
- **The Worker keeps running after the page is done:** call `dispatch.close()`
  and then `worker.terminate()` in the owner, ideally from a `finally` block.
  Closing the client alone does not terminate the Worker.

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
