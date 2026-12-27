import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import test from "node:test";

const playwright = "/home/user/prizerebel/node_modules/playwright/index.mjs";
const chromiumPath = "/home/user/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome";
const server = process.env.HIX2_UI_TEST_URL || "http://127.0.0.1:8123";

test("browser renders chat, model metadata, and inference measurements", {skip: !existsSync(playwright) || !existsSync(chromiumPath) ? "Playwright Chromium is not installed" : false}, async (t) => {
  const {chromium} = await import(playwright);
  const browser = await chromium.launch({executablePath: chromiumPath, headless: true, args: ["--no-sandbox"]});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/models", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({data: [
      {id: "test-model", object: "model", moe_topk: 8},
      {id: "other-model", object: "model", moe_topk: 4},
    ]}),
  }));
  await page.route("**/api/metrics", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      hix2_requests_active: 1,
      hix2_kv_blocks_free: 2,
      hix2_kv_blocks_total: 4,
      'hix2_gpu_vram_used_bytes{gpu="0",render="renderD128"}': 1024 ** 3,
      'hix2_gpu_vram_used_bytes{gpu="1",render="renderD129"}': 2 * 1024 ** 3,
      'hix2_gpu_vram_total_bytes{gpu="0",render="renderD128"}': 8 * 1024 ** 3,
      'hix2_gpu_vram_total_bytes{gpu="1",render="renderD129"}': 8 * 1024 ** 3,
      hix2_decode_steps_total: 100,
    }),
  }));
  await page.route("**/api/profile", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      memory: {live: {
        vram_weights_bytes: 1024 ** 3,
        vram_kv_bytes: 2048,
        vram_kv_active_bytes: 1024,
        disk_spill_bytes: 512,
      }},
      requests: [{active: false, uncached_tokens: 60, output_tokens: 20, prefill_ms: 2000, decode_ms: 1000}],
    }),
  }));
  let engineStatus = "stopped";
  await page.route("**/api/engine**", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      if (route.request().url().endsWith("/load")) engineStatus = "running";
      else engineStatus = "stopped";
      await route.fulfill({contentType: "application/json", body: JSON.stringify({
        managed: true,
        status: engineStatus,
        active: engineStatus === "running" ? body.modelId : null,
        model: engineStatus === "running" ? body.modelId : null,
        error: "",
        models: [{id: "demo", name: "Demo model"}],
        errors: [],
      })});
      return;
    }
    await route.fulfill({contentType: "application/json", body: JSON.stringify({
      managed: true,
      status: engineStatus,
      active: engineStatus === "running" ? "demo" : null,
      model: engineStatus === "running" ? "Demo model" : null,
      error: "",
      models: [{id: "demo", name: "Demo model"}],
      errors: [],
    })});
  });
  await page.route("**/api/chat", (route) => route.fulfill({
    contentType: "text/event-stream",
    body: 'data: {"choices":[{"delta":{"content":"Hello world"}}]}\n\ndata: [DONE]\n\n',
  }));
  await page.goto(server, {waitUntil: "networkidle"});
  await page.locator("#model-select").waitFor();
  assert.equal(await page.locator("#model-select").inputValue(), "test-model");
  assert.equal(await page.locator("#inference-tab").getAttribute("aria-selected"), "true");
  assert.match(await page.locator("#monitor-note").innerText(), /Profile data is available/);
  assert.equal(await page.locator("#inference-panel").isVisible(), true);
  assert.equal(await page.locator("#chat-panel").isVisible(), false);
  assert.match(await page.locator("#engine-status").innerText(), /stopped/i);
  await page.locator("#engine-load-demo").click();
  await page.waitForFunction(() => document.querySelector("#engine-status")?.textContent.toLowerCase() === "running");
  assert.match(await page.locator("#engine-model").innerText(), /demo/);
  await page.locator("#engine-unload").click();
  await page.waitForFunction(() => document.querySelector("#engine-status")?.textContent.toLowerCase() === "stopped");
  await page.locator("#chat-tab").click();
  assert.equal(await page.locator("#chat-tab").getAttribute("aria-selected"), "true");
  assert.equal(await page.locator("#inference-panel").isVisible(), false);
  assert.equal(await page.locator("#chat-panel").isVisible(), true);
  await page.locator("#inference-tab").press("ArrowRight");
  assert.equal(await page.locator("#chat-tab").getAttribute("aria-selected"), "true");
  assert.equal(await page.locator("#chat-panel").isVisible(), true);
  assert.equal(await page.locator("#chat-tab").getAttribute("tabindex"), "0");
  assert.equal(await page.locator("#inference-tab").getAttribute("tabindex"), "-1");
  await page.locator("#inference-tab").press("Home");
  assert.equal(await page.locator("#inference-tab").getAttribute("aria-selected"), "true");
  assert.equal(await page.locator("#inference-panel").isVisible(), true);
  await page.setViewportSize({width: 390, height: 844});
  assert.equal(await page.locator("#inference-panel").evaluate((element) => element.getBoundingClientRect().width), 390);
  assert.equal(await page.locator(".telemetry-grid").evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length), 2);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.equal(await page.locator(".vram-part").first().evaluate((element) => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)");
  assert.equal(await page.locator(".topbar").evaluate((element) => element.scrollWidth <= element.clientWidth), true);
  await page.locator("#chat-tab").click();
  assert.equal(await page.locator("#chat-panel").evaluate((element) => element.getBoundingClientRect().width), 390);
  assert.equal(await page.locator(".history-panel").isVisible(), false);
  await page.setViewportSize({width: 1440, height: 900});
  await page.locator("#inference-tab").click();
  assert.equal(await page.locator(".telemetry-grid").evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length), 5);
  await page.waitForFunction(() => document.querySelector("#metric-decode")?.textContent === "19 tok/s");
  assert.equal(await page.locator("#metric-prefill").innerText(), "30 tok/s");
  assert.equal(await page.locator("#metric-decode-detail").innerText(), "profile · tok/s · 1 s");
  assert.equal(await page.locator("#metric-prefill-detail").innerText(), "profile · tok/s · 2 s");
  assert.equal(await page.locator(".vram-row").count(), 2);
  assert.equal(await page.locator(".vram-row").nth(0).locator(".vram-row-header strong").innerText(), "1 GiB / 8 GiB");
  assert.equal(await page.locator(".vram-row").nth(1).locator(".vram-row-header strong").innerText(), "2 GiB / 8 GiB");
  assert.equal(await page.locator(".vram-fill").nth(0).evaluate((element) => element.style.width), "12.5%");
  assert.equal(await page.locator(".vram-row").nth(0).locator(".vram-exact").innerText(), "1,073,741,824 B used · 8,589,934,592 B total");
  assert.equal(await page.locator(".vram-row").nth(0).locator(".vram-part").count(), 5);
  assert.equal(await page.locator(".vram-row").nth(0).locator(".vram-part strong").first().innerText(), "Unavailable");
  assert.equal(await page.locator(".vram-row").nth(1).locator(".vram-part").count(), 5);
  assert.equal(await page.locator("#metric-kv").innerText(), "50.0%");
  assert.equal(await page.locator("#metric-kv-detail").innerText(), "2 / 4 blocks");
  assert.equal(await page.locator("link[rel=icon]").getAttribute("href"), "favicon.svg");
  const favicon = await (await page.request.get(new URL("favicon.svg", server).href)).text();
  assert.match(favicon, /<title id="title">hix2<\/title>/);
  assert.match(favicon, /<path d="M21 18v28M43 18v28M21 32h22"/);
  assert.doesNotMatch(favicon, /M32 17v15l10 6/);
  assert.equal(await page.locator("#metric-experts").innerText(), "—");
  assert.match(await page.locator("#metric-experts-detail").innerText(), /8 \/ token/);
  await page.locator("#model-select").selectOption("other-model");
  await page.waitForFunction(() => document.querySelector("#metric-experts-detail")?.textContent.includes("4 / token"));
  assert.equal(await page.locator("#metric-experts").innerText(), "—");
  await page.locator("#model-select").selectOption("test-model");
  await page.waitForFunction(() => document.querySelector("#metric-experts-detail")?.textContent.includes("8 / token"));
  assert.equal(await page.locator("#metric-weights").innerText(), "VRAM + host");
  assert.equal(await page.locator("#metric-kv-vram").innerText(), "1 KiB / 2 KiB");
  await page.locator("#chat-tab").click();
  await page.locator("#prompt").fill("Hello");
  await page.locator("#composer").evaluate((form) => form.requestSubmit());
  await page.waitForFunction(() => document.querySelectorAll(".message").length === 2);
  assert.match(await page.locator(".message-assistant").innerText(), /Hello world/);
  await page.locator("#settings-button").click();
  assert.equal(await page.locator("#settings-dialog").evaluate((dialog) => dialog.open), true);
  assert.deepEqual(errors, []);
});
