import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright-core";

const engines = { chromium, firefox, webkit };
const requested = process.argv.slice(2);
if (!requested.length) requested.push("chromium");

const origin = "http://127.0.0.1";
const root = new URL("../", import.meta.url);

// Serve just the fixture and built modules inside Playwright. No listening
// port or external network access is needed for this test.
async function serveFixture(route) {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path === "/") {
        return route.fulfill({ path: fileURLToPath(new URL("test/browser/message-channel.html", root)) });
    }
    if (/^\/dist\/(?:[\w-]+\/)*[\w-]+\.js$/.test(path)) {
        return route.fulfill({ path: fileURLToPath(new URL(path.slice(1), root)) });
    }
    if (/^\/test\/browser\/worker-[\w-]+\.js$/.test(path)) {
        return route.fulfill({ path: fileURLToPath(new URL(path.slice(1), root)) });
    }
    return route.fulfill({ status: 404 });
}

for (const name of requested) {
    if (!Object.hasOwn(engines, name)) throw new Error(`Unknown browser: ${name}`);
    const browser = await engines[name].launch(name === "chromium"
        ? { executablePath: process.env.HERMES_BROWSER, chromiumSandbox: true }
        : {});
    try {
        const page = await browser.newPage();
        page.on("pageerror", (error) => console.error(error));
        await page.route("**/*", serveFixture);
        await page.goto(origin);
        const result = page.locator("#result").filter({ hasText: /^(PASS|FAIL)/ });
        const message = await result.textContent({ timeout: 10_000 });
        if (!message.startsWith("PASS")) throw new Error(`${name}: ${message}`);
        console.log(`${name} ${browser.version()} ${message}`);
    } finally {
        await browser.close();
    }
}
