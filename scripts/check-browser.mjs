import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium, firefox, webkit } from "playwright-core";

const engines = { chromium, firefox, webkit };
const requested = process.argv.slice(2);
if (!requested.length) requested.push("chromium");

const root = new URL("../", import.meta.url);

// Page interception doesn't reliably cover module Worker imports in every
// engine. Serve only the fixtures and built modules on an ephemeral local port.
const server = createServer(async ({ url }, response) => {
    const page = url === "/";
    if (!page && !/^\/(?:dist\/(?:[\w-]+\/)*[\w-]+|test\/browser\/worker-(?:client|server))\.js$/.test(url)) {
        return response.writeHead(404).end();
    }
    try {
        const body = await readFile(new URL(page ? "test/browser/message-channel.html" : url.slice(1), root));
        response.writeHead(200, { "Content-Type": page ? "text/html" : "text/javascript" }).end(body);
    } catch {
        response.writeHead(404).end();
    }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
    for (const name of requested) await checkBrowser(name);
} finally {
    server.close();
}

async function checkBrowser(name) {
    if (!Object.hasOwn(engines, name)) throw new Error(`Unknown browser: ${name}`);
    const browser = await engines[name].launch(name === "chromium"
        ? { executablePath: process.env.HERMES_BROWSER, chromiumSandbox: true }
        : {});
    try {
        const page = await browser.newPage();
        page.on("pageerror", (error) => console.error(error));
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        const result = page.locator("#result").filter({ hasText: /^(PASS|FAIL)/ });
        const message = await result.textContent({ timeout: 10_000 });
        if (!message.startsWith("PASS")) throw new Error(`${name}: ${message}`);
        console.log(`${name} ${browser.version()} ${message}`);
    } finally {
        await browser.close();
    }
}
