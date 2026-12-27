import assert from "node:assert/strict";
import test from "node:test";
import {counterRates, mergeRates, profileRates, requestRates} from "../web/rates.js";
import {deriveTelemetry, formatBytes, formatExactBytes, gpuSum, gpuVram, vramParts} from "../web/telemetry.js";

test("request rates use token usage and exclude cached prompt tokens", () => {
  const rates = requestRates(
    {prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: {cached_tokens: 40}},
    10,
    11,
    12,
  );
  assert.equal(rates.decode_tok_s, 19);
  assert.equal(rates.prefill_tok_s, 60);
  assert.equal(rates.decode_source, "request");
  assert.equal(rates.decode_window_s, 1);
  assert.equal(rates.prefill_window_s, 1);
});

test("request rates leave incomplete phase measurements unavailable", () => {
  const usage = {prompt_tokens: 100, completion_tokens: 20};
  assert.equal(requestRates(usage, 10, null, 12).decode_tok_s, null);
  assert.equal(requestRates(usage, 10, 11, 12).prefill_tok_s, 100);
  assert.equal(requestRates(usage, 10, 11, 12).decode_tok_s, 19);
  assert.equal(requestRates({...usage, completion_tokens: 1}, 10, 11, 12).decode_tok_s, null);
});

test("counter rates handle resets, zero intervals, and missing samples", () => {
  const previous = {hix2_decode_steps_total: 100, hix2_prefill_tokens_computed_total: 200};
  const current = {hix2_decode_steps_total: 110, hix2_prefill_tokens_computed_total: 260};
  const rates = counterRates(previous, current, 10, 12);
  assert.equal(rates.decode_tok_s, 5);
  assert.equal(rates.prefill_tok_s, 30);
  assert.equal(rates.decode_source, "counter steps");
  assert.equal(counterRates(previous, current, 10, 10).decode_tok_s, null);
  assert.equal(counterRates(previous, {hix2_decode_steps_total: 90}, 10, 12).decode_tok_s, null);
  assert.equal(counterRates(null, current, null, 12).prefill_tok_s, null);
});

test("profile rates use separate phase timings and token intervals", () => {
  const rates = profileRates({requests: [
    {active: true, uncached_tokens: 100, output_tokens: 100, prefill_ms: 1000, decode_ms: 1000},
    {active: false, uncached_tokens: 60, output_tokens: 20, prefill_ms: 2000, decode_ms: 1000},
  ]});
  assert.equal(rates.prefill_tok_s, 30);
  assert.equal(rates.decode_tok_s, 19);
  assert.equal(rates.prefill_window_s, 2);
  assert.equal(rates.decode_window_s, 1);
  assert.equal(rates.decode_source, "profile");
  assert.equal(rates.prefill_source, "profile");
  assert.equal(profileRates({requests: []}).decode_tok_s, null);
  assert.equal(profileRates({requests: [{output_tokens: 1, decode_ms: 1000}]}).decode_tok_s, null);
});

test("profile rates take precedence and request rates beat counter estimates", () => {
  const counter = {
    decode_tok_s: 5, prefill_tok_s: 30, decode_window_s: 2, prefill_window_s: 2,
    decode_source: "counter steps", prefill_source: "counter tokens",
  };
  const request = {
    decode_tok_s: 10, prefill_tok_s: 30, decode_window_s: 2, prefill_window_s: 2,
    decode_source: "request", prefill_source: "request",
  };
  const profile = {
    decode_tok_s: 19, prefill_tok_s: 30, decode_window_s: 1, prefill_window_s: 2,
    decode_source: "profile", prefill_source: "profile",
  };
  assert.equal(mergeRates(counter, request).decode_tok_s, 10);
  assert.equal(mergeRates(request, profile).decode_tok_s, 19);
  assert.equal(mergeRates(profile, request).decode_tok_s, 19);
  assert.equal(mergeRates(profile, request).decode_window_s, 1);
  assert.equal(mergeRates(profile, request).prefill_window_s, 2);
});

test("GPU memory sums labelled series and formats unavailable values", () => {
  const metrics = {
    'hix2_gpu_vram_used_bytes{gpu="0"}': 1024 ** 3,
    'hix2_gpu_vram_used_bytes{gpu="1"}': 2 * 1024 ** 3,
    'hix2_gpu_vram_total_bytes{gpu="0"}': 8 * 1024 ** 3,
    'hix2_gpu_vram_total_bytes{gpu="1"}': 8 * 1024 ** 3,
  };
  assert.equal(gpuSum(metrics, "hix2_gpu_vram_used_bytes"), 3 * 1024 ** 3);
  assert.equal(formatBytes(1024 ** 3), "1 GiB");
  assert.equal(formatBytes(null), "—");
});

test("GPU VRAM allocation pairs used and total samples by GPU", () => {
  const gib = 1024 ** 3;
  const metrics = {
    'hix2_gpu_vram_used_bytes{gpu="0",render="renderD128"}': gib,
    'hix2_gpu_vram_used_bytes{gpu="1",render="renderD129"}': 2 * gib,
    'hix2_gpu_vram_total_bytes{gpu="0",render="renderD128"}': 8 * gib,
    'hix2_gpu_vram_total_bytes{gpu="1",render="renderD129"}': 8 * gib,
  };
  assert.deepEqual(gpuVram(metrics), [
    {id: "0", used: gib, total: 8 * gib, percent: 12.5},
    {id: "1", used: 2 * gib, total: 8 * gib, percent: 25},
  ]);
  assert.deepEqual(gpuVram({
    hix2_gpu_vram_used_bytes: gib,
    hix2_gpu_vram_total_bytes: 8 * gib,
  }), [{id: "0", used: gib, total: 8 * gib, percent: 12.5}]);
});

test("GPU VRAM allocation handles missing, zero, and invalid samples", () => {
  const gib = 1024 ** 3;
  assert.deepEqual(gpuVram({
    'hix2_gpu_vram_used_bytes{gpu="0"}': gib,
    'hix2_gpu_vram_total_bytes{gpu="0"}': 0,
    'hix2_gpu_vram_used_bytes{gpu="1"}': -1,
    'hix2_gpu_vram_total_bytes{gpu="1"}': 8 * gib,
  }), [
    {id: "0", used: gib, total: 0, percent: null},
    {id: "1", used: null, total: 8 * gib, percent: null},
  ]);
  assert.equal(gpuVram({
    'hix2_gpu_vram_used_bytes{gpu="0"}': 10 * gib,
    'hix2_gpu_vram_total_bytes{gpu="0"}': 8 * gib,
  })[0].percent, 100);
  assert.deepEqual(gpuVram({}), []);
});

test("VRAM subsystem values remain unavailable without per-GPU gauges", () => {
  const gib = 1024 ** 3;
  const metrics = {
    'hix2_gpu_vram_used_bytes{gpu="0"}': gib,
    'hix2_gpu_vram_total_bytes{gpu="0"}': 8 * gib,
  };
  assert.equal(formatExactBytes(gib), "1,073,741,824 B");
  assert.deepEqual(vramParts(metrics, "0", gib).map((part) => part.bytes), [null, null, null, null, null]);
  assert.deepEqual(vramParts({
    'hix2_gpu_vram_kv_bytes{gpu="0"}': gib,
    'hix2_gpu_vram_experts_bytes{gpu="0"}': 2 * gib,
    'hix2_gpu_vram_weights_bytes{gpu="0"}': 3 * gib,
    'hix2_gpu_vram_vision_bytes{gpu="0"}': 4 * gib,
  }, "0", 11 * gib).map((part) => part.bytes), [gib, 2 * gib, 3 * gib, 4 * gib, gib]);
});

test("telemetry displays real rates and leaves unsupported fields unavailable", () => {
  const values = deriveTelemetry({
    online: true,
    metrics: {
      hix2_requests_active: 1,
      hix2_kv_blocks_free: 2,
      hix2_kv_blocks_total: 4,
      hix2_gpu_vram_used_bytes: 1024 ** 3,
      hix2_gpu_vram_total_bytes: 8 * 1024 ** 3,
      hix2_spec_steps_total: 10,
      hix2_spec_tokens_per_step: 2.5,
      hix2_moe_offload_vram_mb: 512,
    },
    rates: {
      decode_tok_s: 19, prefill_tok_s: 30, decode_window_s: 1, prefill_window_s: 2,
      decode_source: "profile", prefill_source: "profile",
    },
    profile: {memory: {live: {
      vram_weights_bytes: 1024 ** 3,
      vram_kv_bytes: 2048,
      vram_kv_active_bytes: 1024,
      disk_spill_bytes: 512,
    }}},
  }, {id: "test-model", moe_topk: 8});
  assert.equal(values.decode, "19 tok/s");
  assert.equal(values.prefill, "30 tok/s");
  assert.equal(values["decode-detail"], "profile · tok/s · 1 s");
  assert.equal(values["prefill-detail"], "profile · tok/s · 2 s");
  assert.equal(values.vram, "1 GiB / 8 GiB");
  assert.equal(values.kv, "50.0%");
  assert.equal(values.experts, "—");
  assert.equal(values.weights, "VRAM + host");
  assert.equal(values.tokensStep, "2.5");
  assert.equal(values.kvVram, "1 KiB / 2 KiB");
  assert.equal(values.moe, "512 MiB");
  assert.match(values.expertsDetail, /8 \/ token/);
});

test("telemetry prefers profile MoE memory and leaves unsupported values unavailable", () => {
  const values = deriveTelemetry({
    online: true,
    metrics: {hix2_moe_offload_vram_mb: 512},
    profile: {memory: {live: {vram_moe_offload_bytes: 1024 ** 3}}},
  }, null);
  assert.equal(values.moe, "1 GiB");
  assert.equal(deriveTelemetry({metrics: {}}, null).moe, "—");
});

test("telemetry explains live estimates and profiling availability", () => {
  assert.match(deriveTelemetry({online: true, metrics: {}, profile: null}, null)["monitor-note"], /Live metrics.*estimates/);
  assert.match(deriveTelemetry({online: true, metrics: {}, profile: {memory: {live: {}}}}, null)["monitor-note"], /Profile data is available/);
  assert.equal(deriveTelemetry({online: false, metrics: {}, profile: null}, null)["monitor-note"], "Metrics update when hix2 is available.");
});

test("telemetry labels counter decode as steps and does not invent expert counts", () => {
  const values = deriveTelemetry({
    online: true,
    metrics: {hix2_decode_steps_total: 100},
    rates: {
      decode_tok_s: 5, prefill_tok_s: null, decode_window_s: 2, prefill_window_s: null,
      decode_source: "counter steps", prefill_source: null,
    },
    profile: {memory: {live: {vram_weights_bytes: 1024, disk_spill_bytes: 512}}},
  }, null);
  assert.equal(values.decode, "5 steps/s");
  assert.equal(values["decode-detail"], "scheduler counter · steps/s · 2 s");
  assert.equal(values.experts, "—");
  assert.equal(values.weights, "VRAM + host");
});
