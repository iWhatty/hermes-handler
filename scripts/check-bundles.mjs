import { gzipSync } from "node:zlib";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const publicEntries = Object.fromEntries(Object.entries(packageJson.exports).map(([key, value]) => {
    const name = "hermes-handler" + (key === "." ? "" : key.slice(1));
    return [name, resolve(root, value.import)];
}));

if (!existsSync(resolve(root, "dist", "index.js"))) {
    throw new Error("dist is missing. Run corepack pnpm run build first.");
}

const publicEntryPlugin = {
    name: "hermes-handler-built-public-exports",
    setup(buildApi) {
        buildApi.onResolve({ filter: /^hermes-handler(?:\/|$)/ }, (args) => {
            const path = publicEntries[args.path];
            if (!path) throw new Error("Unknown public entry: " + args.path);
            return { path };
        });
    },
};

/**
 * @param {string} name
 * @param {string} source
 */
async function bundle(name, source) {
    const result = await build({
        absWorkingDir: root,
        stdin: { contents: source, resolveDir: root, sourcefile: name + ".mjs" },
        bundle: true,
        format: "iife",
        minify: true,
        platform: "browser",
        target: "es2020",
        treeShaking: true,
        write: false,
        metafile: true,
        plugins: [publicEntryPlugin],
        logLevel: "silent",
    });
    const output = result.outputFiles[0].contents;
    const inputs = Object.keys(result.metafile.inputs).map((file) =>
        relative(root, file).replaceAll("\\", "/"));
    return {
        name,
        minifiedBytes: output.length,
        gzipBytes: gzipSync(output, { level: 9 }).length,
        inputs,
        bytesInOutput: Object.fromEntries(
            Object.entries(result.metafile.outputs)
                .flatMap(([, metadata]) => Object.entries(metadata.inputs))
                .map(([file, metadata]) => [relative(root, file).replaceAll("\\", "/"), metadata.bytesInOutput]),
        ),
    };
}

const bundles = [];
bundles.push(await bundle(
    "client-subpath",
    'import { createHermesClient } from "hermes-handler/client"; globalThis.__entry = createHermesClient;',
));
bundles.push(await bundle(
    "client-root",
    'import { createHermesClient } from "hermes-handler"; globalThis.__entry = createHermesClient;',
));
bundles.push(await bundle(
    "postmessage-client",
    'import { postMessageTransport } from "hermes-handler/transports/postmessage"; globalThis.__entry = postMessageTransport;',
));
bundles.push(await bundle(
    "postmessage-both",
    'import { postMessageTransport, servePostMessage } from "hermes-handler/transports/postmessage"; globalThis.__entry = [postMessageTransport, servePostMessage];',
));

const hasEmittedInput = (bundleResult, suffix) =>
    Object.entries(bundleResult.bytesInOutput)
        .some(([file, bytes]) => bytes > 0 && file.endsWith(suffix));
const assert = (condition, message) => {
    if (!condition) throw new Error(message);
};

for (const bundleResult of bundles.filter(({ name }) => name === "client-subpath" || name === "client-root")) {
    assert(!hasEmittedInput(bundleResult, "dist/HermesHandler.js"), bundleResult.name + " emitted the router");
    assert(!hasEmittedInput(bundleResult, "dist/guard.js"), bundleResult.name + " emitted the guard");
    assert(!hasEmittedInput(bundleResult, "dist/transports/"), bundleResult.name + " emitted a transport");
}

const postmessage = bundles.find((bundleResult) => bundleResult.name === "postmessage-client");
assert(!hasEmittedInput(postmessage, "dist/HermesHandler.js"), "postMessage client emitted the router");
assert(!hasEmittedInput(postmessage, "dist/guard.js"), "postMessage client emitted the guard");
assert(!hasEmittedInput(postmessage, "dist/transports/chrome-runtime.js"), "postMessage client emitted Chrome transport");
assert(!hasEmittedInput(postmessage, "dist/transports/broadcast-channel.js"), "postMessage client emitted BroadcastChannel transport");

const postmessageBoth = bundles.find((bundleResult) => bundleResult.name === "postmessage-both");
assert(
    postmessage.gzipBytes < postmessageBoth.gzipBytes,
    "postMessage-only import did not tree-shake the unused server export",
);

console.log(JSON.stringify({
    packageVersion: packageJson.version,
    bundles: bundles.map(({ name, minifiedBytes, gzipBytes, inputs, bytesInOutput }) => ({
        name,
        minifiedBytes,
        gzipBytes,
        inputs,
        emittedInputs: Object.entries(bytesInOutput)
            .filter(([, bytes]) => bytes > 0)
            .map(([file]) => file),
    })),
    treeShaking: {
        clientExcludesRouterGuardTransports: true,
        postmessageExcludesUnusedTransports: true,
        postmessageClientSmallerThanClientAndServerBundle: true,
    },
}, null, 2));
