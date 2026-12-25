import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import test from "node:test";

const playwright = "/home/user/prizerebel/node_modules/playwright/index.mjs";
const chromiumPath = "/home/user/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome";
const server = process.env.HIX2_UI_TEST_URL || "http://127.0.0.1:8081";

test("browser renders chat, model selection, and settings", {skip: !existsSync(playwright) || !existsSync(chromiumPath) ? "Playwright Chromium is not installed" : false}, async (t) => {
  const {chromium} = await import(playwright);
  const browser = await chromium.launch({executablePath: chromiumPath, headless: true, args: ["--no-sandbox"]});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/models", (route) => route.fulfill({contentType: "application/json", body: JSON.stringify({data: [{id: "test-model"}]})}));
  await page.route("**/api/metrics", (route) => route.fulfill({contentType: "application/json", body: JSON.stringify({hix2_requests_active: 1, hix2_kv_blocks_free: 2, hix2_kv_blocks_total: 4})}));
  await page.route("**/api/chat", (route) => route.fulfill({contentType: "text/event-stream", body: 'data: {"choices":[{"delta":{"content":"Hello world"}}]}\n\ndata: [DONE]\n\n'}));
  await page.goto(server, {waitUntil: "networkidle"});
  await page.locator("#model-select").waitFor();
  assert.equal(await page.locator("#model-select").inputValue(), "test-model");
  await page.locator("#prompt").fill("Hello");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelectorAll(".message").length === 2);
  assert.match(await page.locator(".message-assistant").innerText(), /Hello world/);
  await page.locator("#settings-button").click();
  assert.equal(await page.locator("#settings-dialog").evaluate((dialog) => dialog.open), true);
  assert.deepEqual(errors, []);
});
