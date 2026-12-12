#!/usr/bin/env node

import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const archive = process.argv[2] && resolve(process.cwd(), process.argv[2]);
const corepack = process.platform === "win32" ? "corepack.cmd" : "corepack";

if (!archive || process.argv.length !== 3) {
    console.error("Usage: node scripts/check-packed.mjs <path-to-package.tgz>");
    process.exit(2);
}

async function readJson(file) {
    return JSON.parse(await readFile(file, "utf8"));
}

/** @param {string} command @param {string[]} args @param {string} cwd */
function run(command, args, cwd) {
    const windowsCorepack = command === corepack && process.platform === "win32";
    const executable = windowsCorepack ? (process.env.ComSpec ?? "cmd.exe") : command;
    const executableArgs = windowsCorepack
        ? ["/d", "/s", "/c", [command, ...args].join(" ")]
        : args;
    const result = spawnSync(executable, executableArgs, {
        cwd,
        encoding: "utf8",
        shell: false,
    });
    if (result.error || result.status !== 0) {
        const detail = result.error?.message ?? result.stderr?.trim() ?? "status " + result.status;
        throw new Error(command + " " + args.join(" ") + " failed: " + detail);
    }
    return result.stdout;
}

const packageJson = await readJson(join(rootDir, "package.json"));
const archiveInfo = await stat(archive);
if (!archiveInfo.isFile()) throw new Error("Archive is not a file: " + archive);
if (!archive.toLowerCase().endsWith(".tgz")) throw new Error("Expected a .tgz archive: " + archive);

const fileEntries = Array.isArray(packageJson.files) ? packageJson.files : [];
if (!fileEntries.length) throw new Error("package.json#files must contain the package allowlist");
if (fileEntries.some((entry) =>
    typeof entry !== "string" || entry.startsWith("!") || /[*?[\\]/.test(entry))) {
    throw new Error("package.json#files must use simple files and directories for packed verification");
}

const packageFiles = new Set(["package.json"]);
const packageDirectories = [];
for (const entry of fileEntries) {
    const localPath = join(rootDir, entry);
    let isDirectory = false;
    try { isDirectory = (await stat(localPath)).isDirectory(); }
    catch { /* The archive check reports a missing file below. */ }
    const normalized = entry.replaceAll("\\", "/").replace(/\/$/, "");
    if (isDirectory) packageDirectories.push(normalized);
    else packageFiles.add(normalized);
}

const names = run("tar", ["-tf", archive], rootDir)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
const archivedFiles = names
    .filter((name) => !name.endsWith("/"))
    .map((name) => name.replace(/^package\//, ""));
if (!archivedFiles.includes("package.json")) throw new Error("Packed archive is missing package.json");

const unexpected = archivedFiles.filter((name) =>
    !packageFiles.has(name) && !packageDirectories.some((dir) => name.startsWith(dir + "/")));
const missing = [...packageFiles].filter((name) => !archivedFiles.includes(name));
const emptyDirectories = packageDirectories.filter((dir) =>
    !archivedFiles.some((name) => name.startsWith(dir + "/")));
if (unexpected.length || missing.length || emptyDirectories.length) {
    throw new Error(
        "Packed file allowlist mismatch. Unexpected: " + (unexpected.join(", ") || "none") +
        ". Missing: " + (missing.join(", ") || "none") +
        ". Empty directories: " + (emptyDirectories.join(", ") || "none") + ".",
    );
}

const consumer = await mkdtemp(join(tmpdir(), "hermes-packed-"));
try {
    const consumerPackage = {
        private: true,
        type: "module",
        dependencies: { "hermes-handler": archive },
    };
    await writeFile(join(consumer, "package.json"), JSON.stringify(consumerPackage, null, 2));
    run(corepack, ["pnpm", "install", "--ignore-scripts", "--no-lockfile", "--offline"], consumer);

    const installed = join(consumer, "node_modules", "hermes-handler");
    const installedPackage = await readJson(join(installed, "package.json"));
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
        if (installedPackage[field] && Object.keys(installedPackage[field]).length) {
            throw new Error("Packed package declares runtime " + field + ": " +
                Object.keys(installedPackage[field]).join(", "));
        }
    }

    const entrypointLines = [
        "import assert from \"node:assert/strict\";",
        "const root = await import(\"hermes-handler\");",
        "const client = await import(\"hermes-handler/client\");",
        "const postmessage = await import(\"hermes-handler/transports/postmessage\");",
        "const chromeRuntime = await import(\"hermes-handler/transports/chrome-runtime\");",
        "const broadcastChannel = await import(\"hermes-handler/transports/broadcast-channel\");",
        "const guard = await import(\"hermes-handler/guard\");",
        "const contracts = [[\"hermes-handler\", root, [\"HermesHandler\", \"createHermesClient\", \"getTransferList\", \"setTransferList\"]], [\"hermes-handler/client\", client, [\"createHermesClient\"]], [\"hermes-handler/transports/postmessage\", postmessage, [\"postMessageTransport\", \"servePostMessage\"]], [\"hermes-handler/transports/chrome-runtime\", chromeRuntime, [\"chromeRuntimeTransport\"]], [\"hermes-handler/transports/broadcast-channel\", broadcastChannel, [\"broadcastChannelTransport\"]], [\"hermes-handler/guard\", guard, [\"defineBoundary\", \"classifySender\", \"createGuard\"]]];",
        "for (const [label, value, names] of contracts) for (const name of names) assert.equal(typeof value[name], \"function\", label + \" must export \" + name);",
        "assert.equal(root.createHermesClient, client.createHermesClient);",
    ];
    await writeFile(join(consumer, "entrypoints.mjs"), entrypointLines.join("\n"), "utf8");
    run(process.execPath, ["entrypoints.mjs"], consumer);

    await writeFile(
        join(consumer, "consumer.test-d.ts"),
        await readFile(join(rootDir, "test", "package-consumer.test-d.ts")),
    );
    await writeFile(join(consumer, "tsconfig.json"), JSON.stringify({
        compilerOptions: {
            target: "ES2022",
            module: "ES2022",
            moduleResolution: "Bundler",
            strict: true,
            exactOptionalPropertyTypes: true,
            noEmit: true,
            skipLibCheck: false,
        },
        include: ["consumer.test-d.ts"],
    }, null, 2));
    run(process.execPath, [join(rootDir, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json"], consumer);
    console.log("Packed archive OK: " + relative(process.cwd(), archive));
    console.log("Verified six entry points, TypeScript consumer, package allowlist, and no runtime dependencies.");
} finally {
    await rm(consumer, { recursive: true, force: true });
}
