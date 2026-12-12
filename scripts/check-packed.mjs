// Run only against a trusted archive built from this checkout. The consumer
// executes the packaged JavaScript, without installing anything from a registry.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const [archive] = process.argv.slice(2);
if (process.argv.length !== 3 || !archive.endsWith(".tgz")) {
    throw new Error("Usage: node scripts/check-packed.mjs <path-to-package.tgz>");
}

const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const expected = ["package/package.json"];
for (const entry of manifest.files) {
    const path = join(root, entry);
    if ((await stat(path)).isDirectory()) {
        for (const file of await readdir(path, { recursive: true, withFileTypes: true })) {
            if (!file.isFile()) continue;
            const name = relative(root, join(file.parentPath, file.name)).split(sep).join("/");
            expected.push("package/" + name);
        }
    } else {
        expected.push("package/" + entry);
    }
}

const tarball = resolve(archive);
const listing = execFileSync("tar", ["-tf", tarball], { encoding: "utf8" });
const files = listing.split(/\r?\n/).filter((name) => name && !name.endsWith("/"));
assert.deepEqual(files.sort(), expected.sort(), "Archive contents differ from package.json#files and the current build");

const consumer = await mkdtemp(join(tmpdir(), "hermes-packed-"));
try {
    const installed = join(consumer, "node_modules", manifest.name);
    await mkdir(installed, { recursive: true });
    execFileSync("tar", ["-xzf", tarball, "-C", installed, "--strip-components", "1"]);
    const packed = JSON.parse(await readFile(join(installed, "package.json"), "utf8"));
    for (const key of ["dependencies", "optionalDependencies", "peerDependencies"]) {
        assert.deepEqual(Object.keys(packed[key] ?? {}), [], `Unexpected ${key}`);
    }
    for (const path of files) {
        const name = path.slice("package/".length);
        if (name === "package.json") continue; // pnpm rewrites the manifest.
        const bytes = await readFile(join(installed, name));
        assert.ok(bytes.equals(await readFile(join(root, name))), `Stale archive file: ${name}`);
    }
    // The pinned pnpm version strips these development settings during pack.
    delete manifest.packageManager;
    delete manifest.scripts.prepublishOnly;
    assert.deepEqual(packed, manifest, "Packed package.json differs from the checkout");

    // Copy the same checks outside this repository so self-references cannot
    // resolve to the working tree instead of the packed package.
    const runtimeChecks = ["scripts/check-package-exports.mjs", "scripts/check-public-exports.mjs", "scripts/check-worker.mjs"];
    for (const name of [...runtimeChecks, "test/package-consumer.test-d.ts", "tsconfig.test-package.json"]) {
        const destination = join(consumer, name);
        await mkdir(dirname(destination), { recursive: true });
        await copyFile(join(root, name), destination);
    }
    const run = (...args) => execFileSync(process.execPath, args, { cwd: consumer, stdio: "inherit" });
    for (const check of runtimeChecks) run(check);
    run(join(root, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.test-package.json");
    console.log(`Verified ${packed.name}@${packed.version} (${files.length} files) in an isolated consumer.`);
    console.log("SHA-256", createHash("sha256").update(await readFile(tarball)).digest("hex"));
} finally {
    await rm(consumer, { recursive: true, force: true });
}
