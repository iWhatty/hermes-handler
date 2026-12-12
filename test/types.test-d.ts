// test/types.test-d.ts
//
// TypeScript inference smoke test. Not run by vitest — instead, the
// `test:types` script (added in 1.0.0) runs `tsc --noEmit` on this file
// to verify the type machinery works end-to-end. Compilation success is
// the assertion.

import {
    HermesHandler,
    createHermesClient,
    type ClientOf,
    type HermesResponse,
    type HermesNormalizedResultOf,
    type Routes,
    type RoutesOf,
    type StrictHermesClient,
    type StrictHermesClientRequest,
    type StrictRoutes as DeriveStrictRoutes,
} from "../src/index.js";

// ============================================================================
// Handler map shape inference
// ============================================================================

const hermes = new HermesHandler({
    ping: (): "pong" => "pong",
    "echo-string": (msg: { payload: { value: string } }): string => msg.payload.value,
    "make-num": async (msg: { payload: { n: number } }): Promise<{ doubled: number }> =>
        ({ doubled: msg.payload.n * 2 }),
    "admin:wipe": {
        timeoutMs: 30000,
        handler: async (_msg: { payload: { confirm: true } }): Promise<{ deleted: number }> =>
            ({ deleted: 0 }),
    },
});

type H = typeof hermes;
type Client = ClientOf<H>;

// ============================================================================
// dispatch (server-side direct call) — typed by handler map
// ============================================================================

async function checkDispatch() {
    // Known type, no payload required
    const r1 = await hermes.dispatch({ type: "ping" });
    // Response type narrows: HermesResponse<"pong">
    if (r1.ok) {
        const _result: "pong" = r1.result!;
        void _result;
    }

    // Known type with payload
    const r2 = await hermes.dispatch({ type: "echo-string", payload: { value: "x" } });
    if (r2.ok) {
        const _result: string = r2.result!;
        void _result;
    }

    // @ts-expect-error — 'unknown-route' is not a registered type
    await hermes.dispatch({ type: "unknown-route" });

    // @ts-expect-error — 'ping' takes no payload (type narrowing)
    await hermes.dispatch({ type: "ping", payload: { v: 1 } });
}
void checkDispatch;

// ============================================================================
// createHermesClient<Client> — typed dispatch + on
// ============================================================================

async function checkClient() {
    const transport = {
        send: (_msg: any) => { /* test stub */ },
        subscribe: (_handler: (msg: any) => void) => () => { /* unsub */ },
    };
    // ClientOf<typeof hermes> — derives the route table from the handler
    // map automatically. Use the explicit Client alias to verify.
    const dispatch = createHermesClient<RoutesOf<typeof hermes>>(transport);

    // Known type with correct payload — response typed
    const r1 = await dispatch({ type: "make-num", payload: { n: 4 } });
    if (r1.ok) {
        const _doubled: number = r1.result!.doubled;
        void _doubled;
    }

    // .on returns an unsubscribe function
    const unsub: () => void = dispatch.on("any-event", (payload, msg) => {
        void payload;
        void msg;
    });
    unsub();
    dispatch.close();
}
void checkClient;

// ============================================================================
// StrictHermesClient opt-in payload presence
// ============================================================================

const strictHandlers = {
    noPayload: (): "ok" => "ok",
    optionalPayload: (msg: { payload?: { filter: string } }): number => msg.payload?.filter.length ?? 0,
    requiredPayload: (msg: { payload: { id: string } }): boolean => msg.payload.id.length > 0,
    envelope: (): { ok: true; result: { count: number } } => ({ ok: true, result: { count: 1 } }),
    shorthand: () => ({ ok: true, count: 1, info: { source: "cache" }, requestId: "x" }),
    configured: { handler: async (): Promise<HermesResponse<number>> => ({ ok: true, result: 3 }) },
    failed: () => ({ ok: false as const, error: "missing" }),
};
type AppStrictRoutes = DeriveStrictRoutes<typeof strictHandlers>;
type _NormalizedEnvelopeResult = HermesNormalizedResultOf<typeof strictHandlers.envelope>;
const _normalizedEnvelopeResult: _NormalizedEnvelopeResult = { count: 1 };
void _normalizedEnvelopeResult;

const strictTransport = {
    send: (_msg: any) => {},
    subscribe: (_handler: (msg: any) => void) => () => {},
};
const strictClient: StrictHermesClient<AppStrictRoutes> =
    createHermesClient<AppStrictRoutes, "strict">(strictTransport);
const strictInferred: StrictHermesClient<RoutesOf<typeof hermes>> =
    createHermesClient<RoutesOf<typeof hermes>, "strict">(strictTransport);
const strictNoPayload: StrictHermesClientRequest<AppStrictRoutes, "noPayload"> = { type: "noPayload" };
const strictOptionalPayload: StrictHermesClientRequest<AppStrictRoutes, "optionalPayload"> = { type: "optionalPayload" };
void strictNoPayload; void strictOptionalPayload;

async function checkStrictClient() {
    await strictInferred({ type: "ping" });
    // @ts-expect-error inferred no-payload routes reject a payload
    await strictInferred({ type: "ping", payload: { extra: true } });
    const inferredEcho = await strictInferred({ type: "echo-string", payload: { value: "strict" } });
    if (inferredEcho.ok) {
        const _echo: string = inferredEcho.result!;
        void _echo;
    }

    const noPayload = await strictClient({ type: "noPayload" });
    if (noPayload.ok) {
        const _ok: "ok" = noPayload.result!;
        void _ok;
    }
    // @ts-expect-error noPayload routes reject a payload
    await strictClient({ type: "noPayload", payload: { extra: true } });

    await strictClient({ type: "optionalPayload" });
    await strictClient({ type: "optionalPayload", payload: { filter: "open" } });

    // @ts-expect-error requiredPayload must include its payload
    await strictClient({ type: "requiredPayload" });
    const required = await strictClient({ type: "requiredPayload", payload: { id: "r-1" } });
    if (required.ok) {
        const _value: boolean = required.result!;
        void _value;
    }
    const envelope = await strictClient({ type: "envelope" });
    if (envelope.ok) {
        const _count: number = envelope.result!.count;
        void _count;
    }
    const shorthand = await strictClient({ type: "shorthand" });
    if (shorthand.ok && shorthand.result) {
        const count: number = shorthand.result.count;
        void count;
        // @ts-expect-error diagnostics remain outside the shorthand result
        void shorthand.result.info;
    }
    const configured: HermesResponse<number> = await strictClient({ type: "configured" });
    void configured;
    // @ts-expect-error an error-only handler has no success result
    const impossible: HermesNormalizedResultOf<typeof strictHandlers.failed> = "missing";
    void impossible;
    // @ts-expect-error requiredPayload rejects the wrong payload shape
    await strictClient({ type: "requiredPayload", payload: { filter: "open" } });
}
void checkStrictClient;

// ============================================================================
// Routes<M> extraction
// ============================================================================

type _Routes = Routes<{
    foo: (msg: { payload: { x: number } }) => { y: string };
    bar: { handler: (msg: { payload: { p: boolean } }) => Promise<{ q: number }>; timeoutMs: 1000 };
}>;
// _Routes['foo'] should be { request: { x: number }, response: { y: string } }
// _Routes['bar'] should be { request: { p: boolean }, response: { q: number } }
const _fooReq: _Routes["foo"]["request"] = { x: 1 };
const _fooRes: _Routes["foo"]["response"] = { y: "z" };
const _barReq: _Routes["bar"]["request"] = { p: true };
const _barRes: _Routes["bar"]["response"] = { q: 2 };
void _fooReq; void _fooRes; void _barReq; void _barRes;

// ============================================================================
// HermesResponse discriminated union narrows
// ============================================================================

function checkUnionNarrowing(r: HermesResponse<{ data: string }>) {
    if (r.ok) {
        // result is the success type
        const _result: { data: string } | undefined = r.result;
        void _result;
        // @ts-expect-error — error doesn't exist on the success branch
        void r.error;
    } else {
        // error is always a string on the failure branch
        const _err: string = r.error;
        void _err;
        // @ts-expect-error — result doesn't exist on the failure branch
        void r.result;
    }
}
void checkUnionNarrowing;

// ============================================================================
// hermes-handler/guard
// ============================================================================

import {
    defineBoundary,
    classifySender,
    createGuard,
    type Boundary,
    type Refusal,
    type Rule,
} from "../src/guard.js";

const NAMES = Object.freeze({ PING: "ping", SAVE: "save", STREAM: "stream" });
const RULES: Record<string, Rule> = {
    ping: { from: "any" },
    save: { from: ["extension:popup", "page"], timeoutMs: 1000, feature: "core" },
    stream: { from: "page", port: true },
};
const WORKER: Boundary = defineBoundary("worker", NAMES, { rules: RULES, trusted: "extension" });
defineBoundary("array", ["a", "b"]);

// @ts-expect-error — names must be strings
defineBoundary("bad", [1, 2]);
// @ts-expect-error — trusted is a single kind
defineBoundary("bad", ["a"], { trusted: ["extension"] });

const _types: readonly string[] = WORKER.types;
const _rule: Rule | undefined = WORKER.rule("save");
const _allowed: boolean = WORKER.allows("save", null);
const _owns: boolean = WORKER.owns({ type: "ping" });
void _types; void _rule; void _allowed; void _owns;

const kind = classifySender({ url: "https://example.com/" }, { origin: "chrome-extension://id/", pages: { popup: "/popup.html" } });
const _kind: "extension" | `extension:${string}` | "page" | null = kind;
void _kind;
// @ts-expect-error — origin is required
classifySender({}, {});

const paired = WORKER.pair({
    ping: (): "pong" => "pong",
    save: async (_msg: { payload: { v: number } }) => ({ saved: true }),
});
const guarded = new HermesHandler(paired, { logger: null, shouldHandle: WORKER.owns });

// pair() keeps each route's types, so dispatch stays typed.
async function checkPairedDispatch() {
    const r = await guarded.dispatch({ type: "ping" });
    if (r.ok) {
        const _pong: "pong" = r.result!;
        void _pong;
    }
    // @ts-expect-error — 'nope' is not a paired route
    await guarded.dispatch({ type: "nope" });
}
void checkPairedDispatch;

const guard = createGuard(WORKER, (sender) => classifySender(sender, { origin: "chrome-extension://id/" }), {
    gate: (rule, info) => {
        const _type: string = info.type;
        const _k: string = info.kind;
        void _type; void _k;
        return rule.feature === "ai" ? { ok: false, error: "held", code: "FEATURE_HELD" } : null;
    },
});
guarded.use(guard.middleware);
const refusal = guard.check("save", {});
if (refusal && "info" in refusal) {
    const _code: Refusal["info"]["code"] = (refusal as Refusal).info.code;
    void _code;
}

// classify is handed back, so a plain listener can ask the same question.
const _sameKind: string | null = guard.classify({});
void _sameKind;

// rules may be a thunk; pages may be a list or a classifySender map.
defineBoundary("thunk", NAMES, {
    rules: () => ({ [NAMES.PING]: {}, [NAMES.SAVE]: { from: "extension:popup" }, [NAMES.STREAM]: { port: true } }),
    pages: ["popup"],
});
defineBoundary("map", NAMES, { pages: { popup: "/popup.html" } });
// @ts-expect-error — rules thunk must return a table
defineBoundary("bad", NAMES, { rules: () => 1 });
// @ts-expect-error — pages is a list of names or a name-to-path map
defineBoundary("bad", NAMES, { pages: "popup" });

// Without a gate, check returns the guard's own Refusal.
const plain = createGuard(WORKER, (sender) => classifySender(sender, { origin: "chrome-extension://id/" }));
const plainRefusal = plain.check("save", {});
if (plainRefusal) {
    const _err: string = plainRefusal.error;
    const _c: "UNKNOWN_TYPE" | "SENDER_REFUSED" = plainRefusal.info.code;
    void _err; void _c;
}

// With a gate, check returns Refusal | the gate's refusal; error needs no cast.
const gated = createGuard(WORKER, (sender) => classifySender(sender, { origin: "chrome-extension://id/" }), {
    gate: (rule) => (rule.feature === "ai" ? { ok: false as const, error: "held", info: { code: "FEATURE_HELD" } } : null),
});
const gatedRefusal = gated.check("save", {});
if (gatedRefusal) {
    const _err: string = gatedRefusal.error;
    const _ok: false = gatedRefusal.ok;
    void _err; void _ok;
}
// @ts-expect-error — a gate refusal must have ok: false
createGuard(WORKER, () => "page", { gate: () => ({ ok: true }) });

// @ts-expect-error — classify must take a sender and return a kind or null
createGuard(WORKER, (sender: unknown) => 1);
