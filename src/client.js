// The client sends requests through a supplied transport and matches replies
// by their wire requestId. Dispatch resolves to the parsed response envelope.
// Messages without a requestId can reach type-based broadcast subscribers.
// This entry point has no dependency on the router or its envelope producer.

import { parseWireResponse } from "./internal/wire.js";
import { toErrorString } from "./internal/errors.js";

/**
 * @typedef {Object} HermesClientRequest
 * @property {string} type
 * @property {any} [payload]
 * @property {number} [timeoutMs]  Per-call override. Non-positive or non-finite numbers disable the timeout.
 * @property {AbortSignal} [signal]
 * @property {Transferable[]} [transfer]
 *   Transferable objects inside `payload` (ArrayBuffers, MessagePorts,
 *   ImageBitmaps, ...) to move rather than structured-clone. Forwarded as
 *   the transport's second `send` argument. Transports over channels that
 *   can't transfer (chrome.runtime, BroadcastChannel) ignore it — the
 *   payload still arrives, via copy. After a transferring send, the
 *   buffers are neutered on the sending side; don't reuse them.
 */

/**
 * @typedef {Object} HermesClientWireOut
 * @property {string} type
 * @property {any} [payload]
 * @property {string} requestId
 */

/**
 * @template T
 * @typedef {{ ok: true, result?: T, info?: any } | { ok: false, error: string, info?: any }} HermesClientResponse
 */

/**
 * @typedef {Object} CreateHermesClientOptions
 * @property {(msg: any, transfer?: Transferable[]) => void} send
 *   Sends the request. Replies arrive through `subscribe`. A synchronous throw
 *   or a rejected thenable settles the request with an error envelope.
 *   The second argument carries the request's transfer list when one was
 *   provided; transports that can't transfer may ignore it.
 * @property {(handler: (msg: any) => void) => () => void} subscribe
 *   Subscribe to incoming messages from the server. Called ONCE at client
 *   construction; the client routes messages internally (by `requestId` for
 *   dispatches; by `type` for broadcasts). Must return an unsubscribe
 *   function that the client invokes on `.close()`.
 * @property {number} [defaultTimeoutMs=5000]
 *   Default timeout in ms applied to each dispatch unless overridden. Set to
 *   0, a negative number, or a non-finite number to disable by default.
 * @property {() => string} [idGen]
 *   Optional requestId generator. Default produces `hermes-{timestamp}-{n}`.
 */

/**
 * @typedef {((req: HermesClientRequest) => Promise<HermesClientResponse<any>>) & {
 *   on: (type: string, handler: (payload: any, msg: any) => void) => () => void,
 *   off: (type: string, handler: (payload: any, msg: any) => void) => void,
 *   close: () => void
 * }} HermesClient
 */

let _counter = 0;
function defaultIdGen() {
    _counter = (_counter + 1) | 0;
    return `hermes-${Date.now()}-${_counter}`;
}

/**
 * Create a Hermes client function bound to a specific transport.
 *
 * The returned value is callable as `dispatch(req)` for request/response,
 * AND carries `.on(type, handler)` / `.off(type, handler)` / `.close()` for
 * server-initiated broadcasts.
 *
 * @param {CreateHermesClientOptions} opts
 * @returns {HermesClient}
 */
export function createHermesClient(opts) {
    if (!opts || typeof opts !== "object" || Array.isArray(opts)) {
        throw new TypeError("createHermesClient: options must be an object");
    }

    const { send, subscribe, defaultTimeoutMs = 5000, idGen = defaultIdGen } = opts;
    if (typeof send !== "function") {
        throw new TypeError("createHermesClient: `send` must be a function");
    }
    if (typeof subscribe !== "function") {
        throw new TypeError("createHermesClient: `subscribe` must be a function");
    }
    if (typeof defaultTimeoutMs !== "number") {
        throw new TypeError("createHermesClient: `defaultTimeoutMs` must be a number");
    }
    if (typeof idGen !== "function") {
        throw new TypeError("createHermesClient: `idGen` must be a function");
    }

    /** @type {Map<string, (response?: HermesClientResponse<any>) => void>} */
    const pending = new Map();

    /** @type {Map<string, Map<(payload: any, msg: any) => void, () => void>>} */
    const broadcastHandlers = new Map();

    let closed = false;

    /**
     * @param {Record<string, any>} [info]
     * @returns {HermesClientResponse<any>}
     */
    const closedResponse = (info) => {
        return {
            ok: false,
            error: "Hermes client: client is closed",
            info: { closed: true, ...info },
        };
    };

    /** @param {any} msg */
    function onTransportMessage(msg) {
        if (closed || !msg || typeof msg !== "object") return;

        let requestId;
        try { requestId = msg.requestId; } catch { return; }
        if (typeof requestId === "string") {
            // An unmatched reply can arrive after a timeout or abort.
            pending.get(requestId)?.(parseWireResponse(msg, { requestId }));
            return;
        }

        let type;
        try { type = msg.type; } catch { return; }
        if (typeof type !== "string") return;

        const handlers = broadcastHandlers.get(type);
        if (!handlers?.size) return;

        // Snapshot registrations before any user code. A live iterator could
        // revisit a handler indefinitely if it unsubscribes and resubscribes.
        const recipients = [...handlers];
        let payload;
        try { payload = msg.payload; } catch { return; }
        for (const [handler, registration] of recipients) {
            if (closed) break;
            if (handlers.get(handler) !== registration) continue;
            try { handler(payload, msg); } catch { /* Keep delivering to other subscribers. */ }
        }
    }

    /** @type {(() => void)|null} */
    let unsubscribeTransport = subscribe(onTransportMessage);
    if (typeof unsubscribeTransport !== "function") {
        throw new TypeError("createHermesClient: `subscribe` must return an unsubscribe function");
    }

    /**
     * @param {HermesClientRequest} [req]
     * @returns {Promise<HermesClientResponse<any>>}
     */
    function dispatch(req) {
        if (closed) return Promise.resolve(closedResponse());

        let type;
        let payload;
        let timeoutMs;
        let signal;
        let transfer;
        try {
            // Request getters can throw or close the client during setup.
            const request = req || /** @type {HermesClientRequest} */ ({});
            type = request.type;
            if (closed) return Promise.resolve(closedResponse(typeof type === "string" ? { type } : undefined));
            if (typeof type !== "string" || type.length === 0) {
                return Promise.resolve(/** @type {HermesClientResponse<any>} */ ({
                    ok: false,
                    error: "Hermes client: request.type must be a non-empty string",
                }));
            }
            payload = request.payload;
            timeoutMs = request.timeoutMs;
            signal = request.signal;
            transfer = request.transfer;
        } catch (err) {
            if (closed) return Promise.resolve(closedResponse());
            return Promise.resolve(/** @type {HermesClientResponse<any>} */ ({
                ok: false,
                error: `Hermes client: request fields could not be read (${toErrorString(err)})`,
            }));
        }

        if (closed) return Promise.resolve(closedResponse({ type }));
        if (timeoutMs != null && typeof timeoutMs !== "number") {
            return Promise.resolve(/** @type {HermesClientResponse<any>} */ ({
                ok: false,
                error: "Hermes client: request.timeoutMs must be a number",
            }));
        }
        return new Promise((resolve) => {
            let requestId;
            try {
                requestId = idGen();
            } catch (err) {
                if (closed) {
                    resolve(closedResponse({ type }));
                    return;
                }
                const message = toErrorString(err);
                resolve({
                    ok: false,
                    error: `Hermes client: requestId generation failed (${message})`,
                    info: { type },
                });
                return;
            }

            if (typeof requestId !== "string" || requestId.length === 0) {
                resolve({
                    ok: false,
                    error: "Hermes client: idGen must return a non-empty string",
                    info: { type },
                });
                return;
            }

            // idGen may have closed the client before the request entered pending.
            if (closed) {
                resolve(closedResponse({ requestId, type }));
                return;
            }

            if (pending.has(requestId)) {
                resolve({
                    ok: false,
                    error: "Hermes client: duplicate requestId",
                    info: { requestId, type },
                });
                return;
            }

            const effectiveTimeout = timeoutMs ?? defaultTimeoutMs;

            /** @type {ReturnType<typeof setTimeout>|null} */
            let timeoutHandle = null;
            /** @type {(() => void)|null} */
            let detachSignal = null;
            let settled = false;

            /** @param {HermesClientResponse<any>} [response] Omitted by close(). */
            const settle = (response) => {
                if (settled) return;
                settled = true;
                pending.delete(requestId);
                // Unsubscribing can synchronously abort a request during close().
                const result = !closed && response ? response : closedResponse({ requestId, type });
                if (timeoutHandle !== null) clearTimeout(timeoutHandle);
                detachSignal?.();
                resolve(result);
            };

            // Publish the entry before signal setup and send, which can both
            // call back synchronously.
            pending.set(requestId, settle);

            if (effectiveTimeout > 0 && Number.isFinite(effectiveTimeout)) {
                timeoutHandle = setTimeout(() => {
                    settle({
                        ok: false,
                        error: `Hermes client: timeout after ${effectiveTimeout}ms`,
                        info: { timeout: true, requestId, type },
                    });
                }, effectiveTimeout);
            }

            if (signal) {
                const onAbort = () => settle({ ok: false, error: "Aborted", info: { aborted: true, requestId } });
                try {
                    if (signal.aborted) return onAbort();
                    if (settled) return; // Reading signal.aborted can close the client.
                    try {
                        signal.addEventListener("abort", onAbort, { once: true });
                    } finally {
                        // A custom signal may settle the request while attaching.
                        detachSignal = () => {
                            try { signal.removeEventListener("abort", onAbort); }
                            catch { /* cleanup failure must not prevent settlement */ }
                        };
                        if (settled) detachSignal();
                    }
                } catch (err) {
                    settle({
                        ok: false,
                        error: `Hermes client: AbortSignal setup failed (${toErrorString(err)})`,
                        info: { requestId, type },
                    });
                    return;
                }
            }
            if (settled) return;

            const onSendFailure = (err) => {
                if (settled) return;
                const message = toErrorString(err);
                settle({
                    ok: false,
                    error: `Hermes client: send failed (${message})`,
                    info: { requestId, type },
                });
            };

            try {
                const sendResult = send({ type, payload, requestId }, transfer);
                if (sendResult !== undefined) {
                    const observed = Promise.resolve(sendResult);
                    // A transport can return a native promise with a throwing `then` getter.
                    Promise.prototype.then.call(observed, undefined, onSendFailure);
                }
            } catch (err) {
                onSendFailure(err);
            }
        });
    }

    /**
     * Subscribe to server-initiated broadcasts of a given type. Returns an
     * unsubscribe function. Multiple handlers per type are supported. After
     * `.close()`, valid calls remain harmless no-ops and return a no-op
     * unsubscribe function so cleanup code can stay unconditional.
     * @param {string} type
     * @param {(payload: any, msg: any) => void} handler
     * @returns {() => void}
     */
    dispatch.on = function on(type, handler) {
        if (typeof type !== "string" || type.length === 0) {
            throw new TypeError("dispatch.on: type must be a non-empty string");
        }
        if (typeof handler !== "function") {
            throw new TypeError("dispatch.on: handler must be a function");
        }
        if (closed) return () => {};
        let handlers = broadcastHandlers.get(type);
        if (!handlers) {
            handlers = new Map();
            broadcastHandlers.set(type, handlers);
        }
        // The unsubscribe function also identifies this registration. An old
        // cleanup callback must never remove a newer subscription.
        const existing = handlers.get(handler);
        if (existing) return existing;
        const unsubscribe = () => {
            if (broadcastHandlers.get(type)?.get(handler) === unsubscribe) off(type, handler);
        };
        handlers.set(handler, unsubscribe);
        return unsubscribe;
    };

    /**
     * Unsubscribe a previously-registered broadcast handler. Equivalent to
     * calling the unsubscribe function returned by `.on()`, but accepts the
     * (type, handler) pair for symmetry with addEventListener.
     * @param {string} type
     * @param {(payload: any, msg: any) => void} handler
     */
    function off(type, handler) {
        const handlers = broadcastHandlers.get(type);
        if (!handlers) return;
        handlers.delete(handler);
        if (handlers.size === 0) broadcastHandlers.delete(type);
    }
    dispatch.off = off;

    /**
     * Tear down the transport subscription. After calling `.close()`, the
     * client is terminal: pending dispatches resolve with a closed-client
     * envelope, and future dispatches do not touch the transport. Idempotent.
     */
    dispatch.close = function close() {
        if (closed) return;
        // A transport can deliver messages while unsubscribing.
        closed = true;

        const unsubscribe = unsubscribeTransport;
        unsubscribeTransport = null;
        try {
            unsubscribe?.();
        } finally {
            broadcastHandlers.clear();
            // No new requests can enter pending once closed.
            for (const settle of pending.values()) settle();
        }
    };

    return /** @type {HermesClient} */ (/** @type {unknown} */ (dispatch));
}
