import {
    HermesHandler,
    createHermesClient,
    type ClientOf,
    type HermesClientTransport,
    type HermesResponse,
    type Routes,
    type StrictRoutes,
} from "hermes-handler";

const handlers = {
    ping: (): "pong" => "pong",
    list: (msg: { payload?: { limit: number } }) => msg.payload?.limit ?? 10,
    echo: (msg: { payload: { value: string } }): { value: string } => ({
        value: msg.payload.value,
    }),
};

const hermes = new HermesHandler(handlers);
type AppRoutes = Routes<typeof handlers>;
type AppClient = ClientOf<typeof hermes>;

const transport: HermesClientTransport = {
    send: (message, transfer) => {
        void message;
        void transfer;
    },
    subscribe: (receive) => {
        void receive;
        return () => {};
    },
};

const client: AppClient = createHermesClient<AppRoutes>(transport);
const strictClient = createHermesClient<StrictRoutes<typeof handlers>, "strict">(transport);

async function useTypedClient(): Promise<void> {
    const response = await client({
        type: "echo",
        payload: { value: "hello" },
    });

    if (response.ok) {
        const value: string | undefined = response.result?.value;
        void value;
    } else {
        const error: string = response.error;
        void error;
    }

    // The default client still accepts omitted payloads.
    await client({ type: "echo" });

    await strictClient({ type: "ping" });
    await strictClient({ type: "list" });
    await strictClient({ type: "list", payload: { limit: 5 } });
    await strictClient({ type: "echo", payload: { value: "hello" } });
    // @ts-expect-error the strict client requires a payload for echo
    await strictClient({ type: "echo" });
}

function narrowResponse(response: HermesResponse<string>): string {
    return response.ok ? (response.result ?? "") : response.error;
}

void useTypedClient;
void narrowResponse;
void hermes;
