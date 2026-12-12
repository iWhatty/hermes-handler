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
    let listenerAttached = false;
    /** @type {((msg: any) => void) | null} */
    let attachedListener = null;

    /** @param {any} msg */
    const fanout = (msg) => {
        for (const h of handlers) h(msg);
    };

    const ensureListener = () => {
        if (listenerAttached) return;
        attachedListener = fanout;
        try {
            r.runtime.onMessage.addListener(attachedListener);
            listenerAttached = true;
        } catch (setupError) {
            const failedListener = attachedListener;
            attachedListener = null;
            try { r.runtime.onMessage.removeListener(failedListener); } catch { /* preserve setupError */ }
            throw setupError;
        }
    };

    const detachListenerIfUnused = () => {
        if (!listenerAttached || handlers.size > 0) return;
        r.runtime.onMessage.removeListener(attachedListener);
        attachedListener = null;
        listenerAttached = false;
    };

    /** @param {any} msg */
    const send = (msg) => {
        // sendMessage returns a Promise (Manifest V3 browser.* / chrome.* with
        // returns-promise polyfill). For each dispatch, the response is the
        // sendResponse callback value — we feed it into every subscribed
        // handler so the hermes client matches by requestId.
        /** @param {any} responseOrUndef */
        const apply = (responseOrUndef) => {
            if (responseOrUndef === undefined) return;
            fanout(responseOrUndef);
        };
        /** @param {unknown} err */
        const applyFailure = (err) => {
            // The client can correlate only requests that supplied an id.
            // Raw adapter sends without one should remain fire-and-forget.
            if (typeof msg?.requestId !== "string" || msg.requestId.length === 0) return;
            fanout({
                ok: false,
                error: `Hermes client: send failed (${toErrorString(err)})`,
                info: { requestId: msg.requestId, type: msg.type },
                requestId: msg.requestId,
            });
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
        handlers.add(handler);
        try {
            ensureListener();
        } catch (setupError) {
            handlers.delete(handler);
            throw setupError;
        }
        let subscribed = true;
        return () => {
            if (!subscribed) return;
            subscribed = false;
            handlers.delete(handler);
            detachListenerIfUnused();
        };
    };

    return defineTransport("chromeRuntimeTransport", { send, subscribe });
}
