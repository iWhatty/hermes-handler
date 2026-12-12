import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));

async function measure(specifier, names) {
    // Let esbuild resolve the actual package exports, just as a consumer does.
    const result = await build({
        absWorkingDir: root,
        stdin: { contents: `export { ${names} } from "${specifier}"`, resolveDir: root },
        bundle: true,
        platform: "browser",
        target: "es2022",
        format: "esm",
        minify: true,
        treeShaking: true,
        metafile: true,
        write: false,
    });
    const code = result.outputFiles[0].contents;
    const label = `${specifier} (${names})`;
    console.log(`${label}: ${code.length} B minified, ${gzipSync(code, { level: 9 }).length} B gzip`);

    // The root module imports the router. Only bytes retained in the emitted
    // bundle count, not every source file that esbuild visited.
    const [output] = Object.values(result.metafile.outputs);
    const emitted = new Set(Object.entries(output.inputs)
        .filter(([, input]) => input.bytesInOutput > 0)
        .map(([file]) => file.replaceAll("\\", "/")));
    for (const file of emitted) {
        assert(!/^dist\/(HermesHandler\.js|guard\.js|internal\/envelope\.js)$/.test(file),
            `${label} unexpectedly included ${file}`);
    }
    return emitted;
}

for (const specifier of ["hermes-handler/client", "hermes-handler"]) {
    const files = await measure(specifier, "createHermesClient");
    assert(files.has("dist/client.js"), `${specifier} did not bundle the built client`);
    for (const file of files) {
        assert(!file.startsWith("dist/transports/"), `${specifier} pulled in ${file}`);
    }
}

const port = "hermes-handler/transports/postmessage";
const client = await measure(port, "postMessageTransport");
const both = await measure(port, "postMessageTransport, servePostMessage");
for (const files of [client, both]) {
    assert(files.has("dist/transports/postmessage.js"));
    assert(!files.has("dist/transports/chrome-runtime.js"));
    assert(!files.has("dist/transports/broadcast-channel.js"));
}
// Only the server reads the response transfer registry.
assert(both.has("dist/internal/transfer.js"), "server transfer registry missing");
assert(!client.has("dist/internal/transfer.js"), "client retained server transfer code");
