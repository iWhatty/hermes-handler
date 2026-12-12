import assert from "node:assert/strict";

const contracts = {
    "hermes-handler": ["HermesHandler", "createHermesClient", "getTransferList", "setTransferList"],
    "hermes-handler/client": ["createHermesClient"],
    "hermes-handler/guard": ["classifySender", "createGuard", "defineBoundary"],
    "hermes-handler/transports/postmessage": ["postMessageTransport", "servePostMessage"],
    "hermes-handler/transports/chrome-runtime": ["chromeRuntimeTransport"],
    "hermes-handler/transports/broadcast-channel": ["broadcastChannelTransport"],
};

for (const [specifier, names] of Object.entries(contracts)) {
    const entry = await import(specifier);
    assert.deepEqual(Object.keys(entry).sort(), names.sort(), `Unexpected runtime exports for ${specifier}`);
    for (const name of names) {
        assert.equal(typeof entry[name], "function", `${specifier} must export ${name} as a function`);
    }
}
