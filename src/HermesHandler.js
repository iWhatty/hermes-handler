// The router owns route selection, listener ownership, and middleware.
// Internal modules handle envelope normalization, timeouts, and transfer metadata.

import { normalizePayload, freezeNormalized } from "./internal/envelope.js";
import { withTimeout } from "./internal/timeout.js";
import { safeLog, toErrorString } from "./internal/errors.js";
import { setTransferList } from "./internal/transfer.js";


/**
 * @template T
 * @typedef {Object} HermesOk
 * @property {true} ok
 * @property {T} [result]
 */


/**
 * @typedef {Object} HermesErr
 * @property {false} ok
 * @property {string} error
 * @property {any} [info]
 */


/**
 * @template T
 * @typedef {HermesOk<T> | HermesErr} HermesResponse
 */


/**
 * @typedef {Object} HermesMessage
 * @property {string} type
 * @property {any} [payload]
 * @property {string} [requestId]  // optional correlation id
 */


/**
 * @typedef {Object} HermesContext
 * @property {any} sender
 * @property {number|undefined} tabId
 * @property {AbortSignal|undefined} signal
 * @property {string|undefined} requestId
 * @property {(payload: any) => void} send
 * @property {(...transferables: Transferable[]) => void} transfer
 *   Declare Transferables inside the response (ArrayBuffers, MessagePorts,
 *   ImageBitmaps, ...) that should MOVE to the caller instead of being
 *   structured-cloned. Honored by transfer-capable serving glue
 *   (`servePostMessage`); read via `getTransferList(envelope)` for
 *   hand-rolled transports; harmless elsewhere. Cumulative across calls
 *   within one dispatch.
 */


/**
 * Handler-return contract:
 *
 *   A handler MUST settle the response by one of:
 *     1. Returning a value (will be normalized — primitives become
 *        `{ ok: true, result: value }`; full `{ ok, result?, error? }`
 *        envelopes are accepted verbatim).
 *     2. Calling `ctx.send(payload)` synchronously OR asynchronously
 *        before its returned Promise settles.
 *
 *   Returning `undefined` WITHOUT calling `ctx.send` settles the
 *   dispatch with `{ ok: false, error: "Handler ${type} returned no
 *   response" }`. This is treated as a handler bug — explicit settle
 *   is part of the contract.
 *
 * @callback HermesHandlerFn
 * @param {HermesMessage} msg
 * @param {HermesContext} ctx
 * @returns {HermesResponse<any>|Promise<HermesResponse<any>>|any}
 */

/** @typedef {(msg: any, ctx: any, next: () => Promise<any>) => any} HermesMiddlewareFn */

/**
 * @callback HermesShouldHandleFn
 * @param {any} msg
 * @param {any} sender
 * @returns {boolean}
 */


/**
 * @typedef {Object} HermesLogger
 * @property {(message?: any, ...optionalParams: any[]) => void} [debug]
 * @property {(message?: any, ...optionalParams: any[]) => void} [info]
 * @property {(message?: any, ...optionalParams: any[]) => void} [warn]
 * @property {(message?: any, ...optionalParams: any[]) => void} [error]
 */



/* ------------------------------------------------------------
 * Local helpers (kept here because they're routing-specific)
 * ---------------------------------------------------------- */

/**
 * Type guard for callable values.
 *
 * @param {unknown} value
 * @returns {value is (...args: any[]) => any}
 */
function isFn(value) {
    return typeof value === "function";
}

/**
 * Read an untrusted message field without allowing an accessor or Proxy trap
 * to escape the router boundary. Inaccessible fields are treated as absent.
 * @param {any} msg
 * @param {string} key
 * @returns {any}
 */
function readMessageField(msg, key) {
    if (!msg || typeof msg !== "object") return undefined;
    try { return msg[key]; } catch { return undefined; }
}

/**
 * Derive optional sender metadata without allowing accessors or Proxy traps to
 * escape the router boundary. The raw sender is still passed through unchanged.
 * @param {any} sender
 * @returns {any}
 */
function readSenderTabId(sender) {
    try {
        const tab = sender?.tab;
        return tab?.id;
    } catch {
        return undefined;
    }
}

/**
 * Create best-effort cooperative cancellation state without allowing a broken
 * AbortController implementation to change dispatch settlement.
 * @returns {{ signal: AbortSignal|undefined, abort: () => void }}
 */
function createDispatchAbortContext() {
    let controller;
    try {
        if (typeof AbortController === "undefined") {
            return { signal: undefined, abort: () => {} };
        }
        controller = new AbortController();
    } catch {
        return { signal: undefined, abort: () => {} };
    }

    let signal;
    try { signal = controller.signal; } catch { signal = undefined; }

    return {
        signal,
        abort: () => {
            try { controller.abort(); } catch { /* cleanup is best-effort */ }
        },
    };
}
/** @param {any} type */
function validateRouteName(type) {
    if (typeof type !== "string" || type.length === 0) {
        throw new TypeError("HermesHandler: route type must be a non-empty string");
    }
}


/**
 * @typedef {Object} HermesHandlerConfig
 * @property {HermesHandlerFn} handler  The function called for matching messages.
 * @property {number} [timeoutMs]  Per-handler timeout override (ms). Falls back to class-level `timeoutMs` if omitted. `0` disables timeout for this handler only.
 */

/**
 * Normalize an entry in the handler map. Bare functions become
 * `{ handler: fn }`. Object form is validated and passed through.
 * @param {string} type
 * @param {HermesHandlerFn | HermesHandlerConfig} entry
 * @returns {HermesHandlerConfig}
 */
function normalizeHandlerEntry(type, entry) {
    validateRouteName(type);
    if (isFn(entry)) return { handler: entry };
    if (entry && typeof entry === "object" && isFn(entry.handler)) {
        if (entry.timeoutMs !== undefined && (typeof entry.timeoutMs !== "number" || !Number.isFinite(entry.timeoutMs) || entry.timeoutMs < 0)) {
            throw new Error(`Handler config for ${type}: timeoutMs must be a non-negative finite number`);
        }
        return entry;
    }
    throw new Error(`Handler for ${type} must be a function or { handler, ...config } object`);
}

/**
 * Compose middleware around a terminal dispatch operation.
 *
 * Build the wrappers in reverse so the first registration runs first. Awaiting
 * each middleware here routes synchronous throws and rejections to the same hook.
 *
 * @param {HermesMiddlewareFn[]} middleware
 * @param {() => Promise<any>} terminal
 * @param {any} msg
 * @param {any} ctx
 * @param {(err: any) => HermesResponse<any>} onMiddlewareError
 * @returns {() => Promise<any>}
 */
function composeMiddleware(middleware, terminal, msg, ctx, onMiddlewareError) {
    let chain = terminal;
    for (let i = middleware.length - 1; i >= 0; i--) {
        const middlewareFn = middleware[i];
        const next = chain;
        chain = async () => {
            try {
                return await middlewareFn(msg, ctx, next);
            } catch (err) {
                return onMiddlewareError(err);
            }
        };
    }
    return chain;
}

/**
 * Return the first sent reply or normalize the handler result for middleware.
 *
 * @param {HermesHandler} router
 * @param {string} type
 * @param {any} msg
 * @param {HermesContext} ctx
 * @param {{ value: HermesResponse<any> | undefined }} reply
 * @returns {Promise<HermesResponse<any>>}
 */
async function invokeRoute(router, type, msg, ctx, reply) {
    const entry = router._handlers.get(type);
    if (!entry) return normalizePayload(router._onUnknown(msg, ctx), router._logger);

    const effectiveTimeout = entry.timeoutMs !== undefined ? entry.timeoutMs : router._timeoutMs;
    try {
        const maybeReturn = await withTimeout(
            () => entry.handler(msg, ctx),
            effectiveTimeout,
            () => new Error(`Handler ${type} timed out (${effectiveTimeout} ms)`),
        );
        if (reply.value) return reply.value;
        if (maybeReturn === undefined) {
            return { ok: false, error: `Handler ${type} returned no response` };
        }
        return normalizePayload(maybeReturn, router._logger);
    } catch (err) {
        safeLog(router._logger, "error", `[Hermes] Handler error for ${type}:`, err);
        if (reply.value) return reply.value;
        return router._errorEnvelope(err, msg, ctx);
    }
}


export class HermesHandler {
    /**
     * @param {Record<string, HermesHandlerFn | HermesHandlerConfig>} initialHandlers
     *   Map of msg.type to either a bare handler function or a config object
     *   `{ handler, timeoutMs? }`. Bare functions inherit the class-level
     *   timeout; object form lets each handler declare its own budget.
     * @param {Object} [options]
     * @param {number} [options.timeoutMs=5000]  default timeout (ms) for handlers without their own. Per-handler config overrides this.
     * @param {(msg: any, ctx: any) => any} [options.onUnknown]  override unknown-type response
     * @param {(err: any, msg: any, ctx: any) => any} [options.onError] override error response
     * @param {boolean} [options.ignoreUnknown=false]  let runtime listeners ignore messages without a registered handler
     * @param {HermesShouldHandleFn} [options.shouldHandle]  runtime-listener ownership predicate
     * @param {HermesLogger|null} [options.logger=console]  set to null to silence logs
     */
    constructor(initialHandlers = {}, options = {}) {
        if (!initialHandlers || typeof initialHandlers !== "object" || Array.isArray(initialHandlers)) {
            throw new TypeError("HermesHandler: initialHandlers must be an object map");
        }
        if (!options || typeof options !== "object" || Array.isArray(options)) {
            throw new TypeError("HermesHandler: options must be an object");
        }

        const {
            timeoutMs = 5000,
            onUnknown = (msg, _ctx) => ({ ok: false, error: `Unknown msg.type: ${msg?.type}` }),
            onError = (err) => ({ ok: false, error: toErrorString(err) }),
            ignoreUnknown = false,
            shouldHandle,
            logger = console
        } = options;

        if (typeof timeoutMs !== "number") {
            throw new TypeError("HermesHandler: timeoutMs must be a number");
        }
        if (!isFn(onUnknown)) {
            throw new TypeError("HermesHandler: onUnknown must be a function");
        }
        if (!isFn(onError)) {
            throw new TypeError("HermesHandler: onError must be a function");
        }
        if (typeof ignoreUnknown !== "boolean") {
            throw new TypeError("HermesHandler: ignoreUnknown must be a boolean");
        }
        if (shouldHandle !== undefined && !isFn(shouldHandle)) {
            throw new TypeError("HermesHandler: shouldHandle must be a function");
        }

        /** @type {Map<string, HermesHandlerConfig>} */
        this._handlers = new Map();
        for (const [type, entry] of Object.entries(initialHandlers)) {
            this._handlers.set(type, normalizeHandlerEntry(type, entry));
        }
        this._timeoutMs = timeoutMs;
        this._onUnknown = onUnknown;
        this._onError = onError;
        this._ignoreUnknown = ignoreUnknown === true;
        this._shouldHandle = isFn(shouldHandle) ? shouldHandle : null;

        /** @type {HermesMiddlewareFn[]} */
        this._middleware = [];

        /** @type {HermesLogger|null} */
        this._logger = logger;
    }


    /**
     * Register a middleware. Each middleware is called with
     * `(msg, ctx, next)` for every dispatched message, in registration
     * order. The middleware MUST either:
     *
     *   - return a response envelope (short-circuiting `next()`), OR
     *   - call `await next()` to invoke the rest of the chain (terminating
     *     in the actual handler) and return its result, optionally
     *     transformed
     *
     * Middlewares can: log, time, authenticate, rate-limit, retry,
     * transform input/output, emit metrics, etc. Throws are caught and
     * become error envelopes (same as handler throws).
     *
     * Order matters: middleware registered first wraps middleware
     * registered later (outermost first). The handler runs last.
     *
     * ```js
     * hermes.use(async (msg, ctx, next) => {
     *   const start = performance.now();
     *   const res = await next();
     *   console.info(`[hermes] ${msg.type} ${(performance.now() - start).toFixed(1)}ms ok=${res.ok}`);
     *   return res;
     * });
     * ```
     *
     * @param {HermesMiddlewareFn} fn
     * @returns {this}
     */
    use(fn) {
        if (!isFn(fn)) {
            throw new TypeError("HermesHandler.use: middleware must be a function (msg, ctx, next) => any");
        }
        this._middleware.push(fn);
        return this;
    }


    /**
     * Get a list of currently registered message types.
     *
     * The returned array reflects registration order (Map insertion order).
     * Useful for debugging, diagnostics, or validating integration boundaries.
     *
     * @returns {string[]} Array of registered message type strings.
     */
    types() {
        return [...this._handlers.keys()];
    }


    /**
     * Register (or overwrite) a handler for a given msg.type. Accepts a
     * bare function or a `{ handler, timeoutMs? }` config object.
     * @param {string} type
     * @param {HermesHandlerFn | HermesHandlerConfig} entry
     * @returns {void}
     */
    register(type, entry) {
        this._handlers.set(type, normalizeHandlerEntry(type, entry));
    }

    /**
     * Validate the entire batch before adding or replacing routes.
     * Each entry uses the same shape as `register`.
     * @param {Record<string, HermesHandlerFn | HermesHandlerConfig>} map
     * @returns {void}
     */
    registerMany(map) {
        const entries = Object.entries(map ?? {}).map(([type, entry]) => ({
            type,
            entry,
            config: normalizeHandlerEntry(type, entry),
        }));

        // An override can change arbitrary routes. Give it a working copy
        // so a failed registration can restore the entire previous map.
        if (this.register !== HermesHandler.prototype.register) {
            const previous = this._handlers;
            this._handlers = new Map(previous);
            try {
                for (const { type, entry } of entries) {
                    this.register(type, entry);
                }
            } catch (err) {
                this._handlers = previous;
                throw err;
            }
            return;
        }

        for (const { type, config } of entries) {
            this._handlers.set(type, config);
        }
    }

    /** Remove a handler for a given msg.type */
    /** @param {string} type */
    unregister(type) {
        this._handlers.delete(type);
    }

    /** Check if a handler exists for a given msg.type */
    /** @param {string} type */
    has(type) {
        return this._handlers.has(type);
    }


    /**
     * Create a listener for runtime.onMessage. For claimed messages, return the
     * dispatch promise or keep the reply channel open for the callback.
     * @returns {(msg: any, sender: any, sendResponse?: (payload: any) => void) => any}
     */
    getListener() {
        return (msg, sender, sendResponse) => {
            const ownership = this._ownsMessage(msg, sender);
            if (!ownership) {
                return false;
            }

            const tabId = readSenderTabId(sender);
            const dispatchPromise = this._dispatch(
                msg,
                sender,
                typeof ownership === "string" ? ownership : undefined,
                tabId,
            );

            // Promise-returning listeners can return the dispatch directly.
            if (!isFn(sendResponse)) return dispatchPromise;

            /** @param {any} response */
            const respond = (response) => {
                try {
                    sendResponse(response);
                } catch (err) {
                    safeLog(this._logger, "error", "[Hermes] sendResponse error:", err);
                }
            };

            dispatchPromise.then(
                respond,
                (err) => respond(this._errorEnvelope(err, msg, { sender, tabId })),
            );

            return true; // keep the port open for async response
        };
    }

    /**
     * Decide whether a runtime listener should claim this message.
     *
     * `dispatch()` intentionally bypasses this gate so direct callers keep the
     * deterministic Hermes response contract for invalid and unknown messages.
     *
     * @param {any} msg
     * @param {any} sender
     * @returns {boolean|string}
     */
    _ownsMessage(msg, sender) {
        if (this._shouldHandle) {
            try {
                return this._shouldHandle(msg, sender) === true;
            } catch (err) {
                safeLog(this._logger, "error", "[Hermes] shouldHandle error:", err);
                return false;
            }
        }

        if (!this._ignoreUnknown) {
            return true;
        }

        const type = readMessageField(msg, "type");
        if (typeof type !== "string" || type.length === 0 || !this._handlers.has(type)) return false;
        // Return the validated type so dispatch does not invoke a getter twice.
        return type;
    }

    /**
     * Invoke the user error hook without letting a broken hook reject dispatch.
     * @param {any} err
     * @param {any} msg
     * @param {any} ctx
     * @returns {HermesResponse<any>}
     */
    _errorEnvelope(err, msg, ctx) {
        const requestId = ctx?.requestId ?? readMessageField(msg, "requestId");
        try {
            return freezeNormalized(this._onError(err, msg, ctx), this._logger, requestId);
        } catch {
            return freezeNormalized(
                { ok: false, error: toErrorString(err) },
                this._logger,
                requestId
            );
        }
    }

    // ---- Core dispatch ------------------------------------------------------
    /**
     * @param {any} msg
     * @param {any} sender
     * @param {string} [ownedType] Type already validated by the listener ownership gate.
     * @param {any} [tabId] Safely derived sender tab ID.
     * @returns {Promise<HermesResponse<any>>}
     */
    async _dispatch(msg, sender, ownedType, tabId) {
        // Echo requestId from request → response so manual transports
        // (postMessage, MessageChannel, BroadcastChannel, …) get correlation
        // without hand-plumbing. Captured up here so all early-return paths
        // (invalid message, missing type, unknown handler) stamp it too.
        const reqId = readMessageField(msg, "requestId");

        if (!msg || typeof msg !== "object") {
            return freezeNormalized({ ok: false, error: "Invalid message: msg expected to be an object" }, this._logger, reqId);
        }

        const type = ownedType ?? readMessageField(msg, "type");

        if (typeof type !== "string" || !type) {
            return freezeNormalized({ ok: false, error: "Invalid message: msg missing string 'type'" }, this._logger, reqId);
        }

        // Most handlers never read ctx.signal. A first read after dispatch
        // (for example, by work that outlived its timeout) must see it aborted.
        /** @type {ReturnType<typeof createDispatchAbortContext> | undefined} */
        let abortContext;
        let finished = false;

        /** @type {{ sent: boolean, value: HermesResponse<any> | undefined }} */
        const reply = { sent: false, value: undefined };

        /** @type {Transferable[]|undefined} */
        let transferables;

        const ctx = {
            sender,
            // Two- and three-argument legacy _dispatch callers still derive
            // tabId here. The four-argument listener path already captured it
            // before dispatch, including an intentional `undefined` value.
            tabId: arguments.length >= 4 ? tabId : readSenderTabId(sender),
            get signal() {
                if (!abortContext) {
                    abortContext = createDispatchAbortContext();
                    if (finished) abortContext.abort();
                }
                return abortContext.signal;
            },
            set signal(value) {
                // Middleware can replace the exposed signal. Only the router's
                // original controller belongs to this dispatch.
                if (abortContext) abortContext.signal = value;
                else abortContext = { signal: value, abort() {} };
            },
            requestId: reqId,
            send: (/** @type {any} */payload) => {
                if (reply.sent) {
                    safeLog(this._logger, "warn", "[Hermes] Multiple send attempts", { type });
                    return;
                }

                // Claim the first reply before normalization can invoke user code.
                reply.sent = true;
                try {
                    reply.value = freezeNormalized(payload, this._logger, reqId);
                } catch (err) {
                    // Middleware observing next() must see the same frozen fallback.
                    reply.value = freezeNormalized({ ok: false, error: "No response" }, this._logger, reqId);
                    throw err;
                }
            },
            // Collect Transferables for the response. The list rides
            // OUTSIDE the (frozen) envelope in a WeakMap — see
            // internal/transfer.js — and is registered against the final
            // envelope just before _dispatch returns.
            transfer: (/** @type {Transferable[]} */ ...items) => {
                for (const item of items) {
                    if (item != null) (transferables ??= []).push(item);
                }
            }

        };

        const chain = composeMiddleware(
            this._middleware,
            () => invokeRoute(this, type, msg, ctx, reply),
            msg,
            ctx,
            (err) => {
                safeLog(this._logger, "error", `[Hermes] Middleware error for ${type}:`, err);
                return this._errorEnvelope(err, msg, ctx);
            },
        );

        try {
            const chainResponse = await chain();
            if (!reply.sent) {
                ctx.send(chainResponse === undefined
                    ? { ok: false, error: `Chain for ${type} returned no response` }
                    : chainResponse);
            }
        } catch (err) {
            // Defensive: chain shouldn't throw (middleware/handler errors
            // are caught above), but if it does we want a clean envelope.
            safeLog(this._logger, "error", `[Hermes] Dispatch chain error for ${type}:`, err);
            if (!reply.sent) {
                ctx.send(this._errorEnvelope(err, msg, ctx));
            }
        } finally {
            // NOTE: Abort does not stop JS execution, but lets handlers cooperate.
            finished = true;
            abortContext?.abort();
        }

        // Error envelopes can carry transfer metadata too when a handler
        // transferred a value before throwing.
        const response = /** @type {HermesResponse<any>} */ (reply.value);
        if (transferables?.length) setTransferList(response, transferables);
        return response;
    }

    /**
     * Dispatch a message through the router (useful for testing / non-runtime environments).
     * @param {HermesMessage} msg
     * @param {any} [sender]
     * @returns {Promise<HermesResponse<any>>}
     */
    dispatch(msg, sender) {
        return this._dispatch(msg, sender, undefined, readSenderTabId(sender));
    }



}
