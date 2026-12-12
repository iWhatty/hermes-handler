// src/transports/chrome-runtime.js
//
// Transport adapter for `chrome.runtime.sendMessage` / `onMessage` style
// messaging in WebExtensions. Plugs into `createHermesClient` from
// `hermes-handler/client`.
//
// Note: the WebExtension runtime correlates request/response via
// sendResponse callback handles, so on the *router* side prefer
// `hermes.getListener()` directly with `browser.runtime.onMessage.addListener`.
// This adapter is for cases where the *client* side wants to use the
// same dispatch API as other transports.
//
// Usage:
//
//   import { createHermesClient } from 'hermes-handler/client';
//   import { chromeRuntimeTransport } from 'hermes-handler/transports/chrome-runtime';
//
//   const dispatch = createHermesClient(
//     chromeRuntimeTransport({ tabId: someTabId })  // omit tabId for runtime.sendMessage
//   );

/**
 * @typedef {Object} ChromeRuntimeTransportOptions
 * @property {number | undefined} [tabId]
 *   If set, messages require `chrome.tabs.sendMessage(tabId, ...)`. Otherwise
 *   they go to `chrome.runtime.sendMessage(...)` (background SW or other
 *   extension contexts).
 * @property {any} [runtime]
 *   Inject a custom runtime (defaults to `globalThis.browser ?? globalThis.chrome`).
 *   Useful for tests.
 */

import { toErrorString } from "../internal/errors.js";
import { defineTransport } from "./_base.js";

/**
 * @param {ChromeRuntimeTransportOptions} [opts]
 */
export function chromeRuntimeTransport(opts = {}) {
    const { tabId, runtime } = opts;
    const g = /** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : {});
    const r = runtime ?? g.browser ?? g.chrome;
    if (!r || !r.runtime) {
        throw new Error("chromeRuntimeTransport: no chrome/browser runtime available");
    }

    /** @type {Set<(msg: any) => void>} */
    const handlers = new Set();

    /** @param {any} msg */
    const fanout = (msg) => {
        for (const handler of [...handlers]) {
            if (handlers.has(handler)) handler(msg);
        }
    };

    /** @param {any} msg */
    const send = (msg) => {
        const requestId = msg?.requestId;
        const expectsReply = typeof requestId === "string" && requestId.length > 0;
        /** @param {string} error */
        const fail = (error) => {
            if (expectsReply) fanout({ ok: false, error, info: { requestId, type: msg.type }, requestId });
        };
        /** @param {unknown} err */
        const applyFailure = (err) => fail(`Hermes client: send failed (${toErrorString(err)})`);
        /** @param {any} response */
        const apply = (response) => {
            // A sendMessage promise belongs to this request. Only onMessage
            // can deliver broadcasts. Snapshot once so getters cannot change
            // the correlation ID between validation and delivery.
            if (!expectsReply) return;
            let reply;
            try { reply = { ...response }; } catch { /* unreadable response */ }
            if (reply?.requestId !== requestId) {
                fail("Hermes client: missing or mismatched runtime reply requestId");
                return;
            }
            fanout(reply);
        };
        try {
            let response;
            if (tabId !== undefined) {
                const tabs = r.tabs;
                if (typeof tabs?.sendMessage !== "function") {
                    throw new Error("chromeRuntimeTransport: tabs.sendMessage is unavailable for tabId");
                }
                response = tabs.sendMessage(tabId, msg);
            } else {
                response = r.runtime.sendMessage(msg);
            }
            if (response && typeof response.then === "function") {
                // Keep a subscriber exception from being misreported as a
                // runtime send failure while still avoiding an unhandled chain.
                response.then(apply, applyFailure).catch(() => {});
            }
        } catch (err) {
            applyFailure(err);
        }
    };

    /** @param {(msg: any) => void} handler */
    const subscribe = (handler) => {
        const first = handlers.size === 0;
        handlers.add(handler);
        if (first) {
            try {
                r.runtime.onMessage.addListener(fanout);
            } catch (setupError) {
                handlers.delete(handler);
                try { r.runtime.onMessage.removeListener(fanout); } catch { /* preserve setupError */ }
                throw setupError;
            }
        }
        let subscribed = true;
        return () => {
            if (!subscribed) return;
            subscribed = false;
            if (handlers.delete(handler) && handlers.size === 0) {
                r.runtime.onMessage.removeListener(fanout);
            }
        };
    };

    return defineTransport("chromeRuntimeTransport", { send, subscribe });
}
