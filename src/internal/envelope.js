// src/internal/envelope.js
//
// Wire envelope contract — single source of truth for both the router
// side (HermesHandler) and the client side (createHermesClient).
//
// Canonical envelope:
//
//   request:    { type, payload?, requestId? }
//   response:   { ok: true,  result?, info?, requestId? }
//               { ok: false, error,   info?, requestId? }
//   broadcast:  { type, payload? }                       ← no requestId
//
// Both sides validate against this shape. The router NORMALIZES
// outgoing responses (raw handler returns → canonical shape); the
// client PARSES incoming responses (wire shape → typed envelope for
// the dispatch resolver).

import { getTransferList, setTransferList } from "./transfer.js";
import { safeLog } from "./errors.js";

// ============================================================================
// Canonical key sets
// ============================================================================

/** Full set of fields the canonical envelope reserves. */
export const HERMES_KEYS = new Set(["ok", "result", "error", "info", "requestId"]);

/** Subset of canonical fields valid on `ok:true` responses. */
export const HERMES_KEYS_SUCCESS = new Set(["ok", "result", "info", "requestId"]);

/** Subset of canonical fields valid on `ok:false` responses. */
export const HERMES_KEYS_ERROR = new Set(["ok", "error", "info", "requestId"]);

// ============================================================================
// Idempotency marker
// ============================================================================

// Middleware pipelines normalize at handlerInvocation so the chain sees
// canonical envelopes; ctx.send then normalizes again. Without this
// marker, the second pass would re-shunt `info` into `info.handlerInfo`
// recursively. Symbol so it never collides with user keys;
// non-enumerable so it stays out of Object.keys / JSON / for-in.
export const NORMALIZED_MARKER = Symbol("hermes:normalized");

/**
 * @param {any} obj
 * @returns {boolean}
 */
export function isNormalized(obj) {
    return obj != null && typeof obj === "object" && obj[NORMALIZED_MARKER] === true;
}

/**
 * @param {object} obj
 */
function markNormalized(obj) {
    Object.defineProperty(obj, NORMALIZED_MARKER, { value: true, enumerable: false });
}

// ============================================================================
// Field collection: shunt non-canonical fields into `info` or `result`
// ============================================================================

/**
 * Collect fields from a payload that are not part of the given canonical key set.
 *
 * @param {any} payload
 * @param {ReadonlySet<string>} skipKeys
 * @returns {Record<string, any> | null}
 */
function collectExtraFields(payload, skipKeys) {
    /** @type {Record<string, any> | null} */
    let extras = null;
    // Object.entries would evaluate getters even for fields handled above.
    for (const key of Object.keys(payload)) {
        if (skipKeys.has(key)) continue;
        const value = payload[key];
        if (value === undefined) continue;
        extras ??= {};
        if (key in extras) {
            // Shadow inherited properties such as "__proto__" without invoking setters.
            Object.defineProperty(extras, key, { value, enumerable: true, writable: true, configurable: true });
        } else {
            extras[key] = value;
        }
    }
    return extras;
}

/**
 * Collect diagnostics for an error or explicit-result success envelope.
 * Handler-set `info` stays canonical unless extras force a combined bag.
 *
 * @param {any} payload
 * @param {boolean} ok
 * @param {import("../types").HermesLogger | null} logger
 * @returns {any}
 */
function collectEnvelopeInfo(payload, ok, logger) {
    const extras = collectExtraFields(payload, ok ? HERMES_KEYS_SUCCESS : HERMES_KEYS_ERROR);
    const info = "info" in payload ? payload.info : undefined;
    if (!extras) return info;
    if (logger) {
        safeLog(logger, "warn", `[Hermes] ok:${ok} response contained extra fields; preserved in info`, {
            extraKeys: Object.keys(extras)
        });
    }
    return info === undefined ? extras : { handlerInfo: info, ...extras };
}

/**
 * Normalize a handler return value into a canonical HermesResponse.
 *
 * Goals:
 *  - Accept primitives, partial envelopes, and well-formed envelopes
 *  - Always emit a deterministic `{ ok: true, result?, ... } | { ok: false, error, ... }`
 *  - Preserve handler-set diagnostics under `info` instead of dropping them
 *  - Idempotent: calling twice produces the same output (via NORMALIZED_MARKER)
 *
 * @param {any} payload
 * @param {import("../types").HermesLogger | null} [logger]
 * @returns {{ ok: true, result?: any, info?: any, requestId?: string } | { ok: false, error: string, info?: any, requestId?: string }}
 */
export function normalizePayload(payload, logger = null) {
    // Idempotency short-circuit.
    if (isNormalized(payload)) {
        return payload;
    }

    // Non-envelope return → wrap as ok:true with the value as result.
    if (!payload || typeof payload !== "object" || !("ok" in payload)) {
        /** @type {{ ok: true, result?: any }} */
        const out = { ok: true, result: payload };
        markNormalized(out);
        return out;
    }

    // Malformed: `ok` exists but isn't a boolean.
    const ok = payload.ok;
    if (typeof ok !== "boolean") {
        const out = { ok: false, error: "Invalid response: 'ok' must be boolean" };
        markNormalized(out);
        return out;
    }

    // Error envelope.
    if (!ok) {
        const error = payload.error;
        if (typeof error !== "string") {
            const out = { ok: false, error: "Invalid response: missing 'error' string" };
            markNormalized(out);
            return out;
        }

        const info = collectEnvelopeInfo(payload, ok, logger);

        /** @type {{ ok: false, error: string, info?: any, requestId?: string }} */
        const errOut = { ok: false, error };
        if ("requestId" in payload) errOut.requestId = payload.requestId;
        if (info !== undefined) errOut.info = info;
        markNormalized(errOut);
        return errOut;
    }

    // Success envelope.
    /** @type {{ ok: true, result?: any, info?: any, requestId?: string }} */
    const out = { ok: true };
    if ("requestId" in payload) out.requestId = payload.requestId;

    if ("result" in payload) {
        out.result = payload.result;

        const info = collectEnvelopeInfo(payload, ok, logger);
        if (info !== undefined) out.info = info;

        markNormalized(out);
        return out;
    }

    const result = collectExtraFields(payload, HERMES_KEYS);
    if (result) {
        out.result = result;
    }

    const error = "error" in payload ? payload.error : undefined;
    const info = "info" in payload ? payload.info : undefined;
    if (error !== undefined) {
        safeLog(logger, "warn", "[Hermes] ok:true response contained error field; preserved in info");
        out.info = info === undefined ? { error } : { handlerInfo: info, error };
    } else if (info !== undefined) {
        out.info = info;
    }

    markNormalized(out);
    return out;
}

/**
 * Normalize, optionally stamp `requestId`, then shallow-freeze.
 *
 * The router uses this on every dispatch return path so manual
 * transports (postMessage, BroadcastChannel, MessageChannel, ...)
 * inherit requestId correlation without hand-plumbing it. The
 * chrome.runtime path via `getListener()` doesn't strictly need it
 * (callback transport correlates by sendResponse handle) but stamps
 * it anyway for consistency.
 *
 * If the handler already set `requestId` on the response, the
 * handler's value wins (collected via `normalizePayload` first).
 *
 * @param {any} payload
 * @param {import("../types").HermesLogger | null} [logger]
 * @param {string | undefined} [requestId]
 */
export function freezeNormalized(payload, logger = null, requestId = undefined) {
    let normalized = normalizePayload(payload, logger);
    if (
        normalized &&
        typeof normalized === "object" &&
        requestId !== undefined &&
        !("requestId" in normalized)
    ) {
        if (!Object.isExtensible(normalized)) {
            const transfer = getTransferList(normalized);
            const stamped = { ...normalized, requestId };
            markNormalized(stamped);
            setTransferList(stamped, transfer);
            normalized = stamped;
        } else {
            /** @type {any} */ (normalized).requestId = requestId;
        }
    }
    return normalized && typeof normalized === "object"
        ? Object.freeze(normalized)
        : normalized;
}

// NOTE: parseWireResponse (the inverse of normalize, used on the
// client side to parse incoming wire messages) lives in
// `./wire.js` — kept separate so client bundles don't pull in
// this module's normalize + marker + key sets (~4 KB gz that
// tree-shaking can't strip when the modules share a file).
