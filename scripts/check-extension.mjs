import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const dir = await mkdtemp(join(tmpdir(), "hermes-mv3-"));
let context;
try {
    await build({
        entryPoints: ["test/browser/extension.js"],
        outfile: join(dir, "extension.js"),
        bundle: true,
    });
    await writeFile(join(dir, "manifest.json"), JSON.stringify({
        manifest_version: 3,
        name: "HermesHandler test",
        version: "1.0",
        background: { service_worker: "extension.js" },
        content_scripts: [{ matches: ["http://127.0.0.1/*"], js: ["extension.js"] }],
    }));
    context = await chromium.launchPersistentContext("", {
        channel: "chromium",
        executablePath: process.env.HERMES_BROWSER,
        chromiumSandbox: true,
        args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
    });
    const page = await context.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
    await page.goto("http://127.0.0.1/");
    const text = await page.locator("body").filter({ hasText: /\S/ }).textContent({ timeout: 15000 });
    const { relay, other, unavailable, mismatch } = JSON.parse(text);
    assert.deepEqual(relay, { ok: true, result: "from tab" });
    assert.deepEqual(other, { ok: true, result: "second listener" });
    assert.equal(unavailable.ok, false);
    assert.match(unavailable.error, /tabs\.sendMessage is unavailable/);
    assert.equal(unavailable.info.requestId, "unavailable-id");
    assert.equal(mismatch.ok, false);
    assert.match(mismatch.error, /requestId/);
    assert.equal(mismatch.info.requestId, "mismatch-id");
    console.log(`Chromium ${context.browser()?.version()} MV3 passed reply correlation, runtime and tab delivery, shared listener ownership and unavailable tab handling.`);
} finally {
    await context?.close();
    await rm(dir, { recursive: true, force: true });
}
