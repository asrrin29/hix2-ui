import {formatNumber} from "./protocol.js";

function numberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function firstNumber(values) {
  for (const value of values) {
    const number = numberOrNull(value);
    if (number !== null) return number;
  }
  return null;
}

export function formatBytes(value) {
  const bytes = numberOrNull(value);
  if (bytes === null) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let unit = 0;
  let scaled = bytes;
  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  return `${formatNumber(scaled, 1)} ${units[unit]}`;
}

export function formatMemory(used, total) {
  const usedBytes = numberOrNull(used);
  const totalBytes = numberOrNull(total);
  if (usedBytes === null && totalBytes === null) return "—";
  return `${formatBytes(usedBytes)} / ${formatBytes(totalBytes)}`;
}

export function formatExactBytes(value) {
  const bytes = numberOrNull(value);
  return bytes === null ? "—" : `${formatNumber(bytes)} B`;
}

export function gpuSum(metrics, name) {
  const samples = Object.entries(metrics)
    .filter(([key]) => key === name || key.startsWith(`${name}{`))
    .map(([, value]) => numberOrNull(value))
    .filter((value) => value !== null);
  if (!samples.length) return null;
  return samples.reduce((sum, value) => sum + value, 0);
}

export function gpuCount(metrics, name) {
  const labels = new Set();
  for (const key of Object.keys(metrics)) {
    if (key !== name && !key.startsWith(`${name}{`)) continue;
    const match = key.match(/gpu="([^"]+)"/);
    if (match) labels.add(match[1]);
  }
  return labels.size || (Object.keys(metrics).some((key) => key === name || key.startsWith(`${name}{`)) ? 1 : 0);
}

function gpuId(key) {
  const match = key.match(/(?:^|[,{])gpu="([^"]+)"/);
  return match?.[1] || "0";
}

export function gpuVram(metrics) {
  const used = new Map();
  const total = new Map();
  for (const [key, value] of Object.entries(metrics || {})) {
    const bytes = numberOrNull(value);
    if (bytes === null) continue;
    const id = gpuId(key);
    if (key === "hix2_gpu_vram_used_bytes" || key.startsWith("hix2_gpu_vram_used_bytes{")) {
      used.set(id, bytes);
    } else if (key === "hix2_gpu_vram_total_bytes" || key.startsWith("hix2_gpu_vram_total_bytes{")) {
      total.set(id, bytes);
    }
  }
  const ids = [...new Set([...used.keys(), ...total.keys()])]
    .sort((a, b) => {
      const aNumber = Number(a);
      const bNumber = Number(b);
      return Number.isFinite(aNumber) && Number.isFinite(bNumber) && aNumber !== bNumber
        ? aNumber - bNumber
        : a.localeCompare(b);
    });
  return ids.map((id) => {
    const usedBytes = used.get(id) ?? null;
    const totalBytes = total.get(id) ?? null;
    const percent = usedBytes !== null && totalBytes > 0
      ? Math.min(100, Math.max(0, (usedBytes / totalBytes) * 100))
      : null;
    return {id, used: usedBytes, total: totalBytes, percent};
  });
}

const VRAM_PART_DEFINITIONS = [
  {key: "kv", label: "KV cache", names: ["hix2_gpu_vram_kv_bytes"]},
  {key: "experts", label: "Experts", names: ["hix2_gpu_vram_experts_bytes", "hix2_gpu_vram_moe_bytes"]},
  {key: "weights", label: "Weights", names: ["hix2_gpu_vram_weights_bytes"]},
  {key: "vision", label: "Vision tower", names: ["hix2_gpu_vram_vision_bytes", "hix2_gpu_vram_vision_tower_bytes"]},
  {key: "other", label: "Other", names: ["hix2_gpu_vram_other_bytes"]},
];

function gpuMetric(metrics, names, id) {
  for (const name of names) {
    for (const [key, value] of Object.entries(metrics || {})) {
      if (key !== name && !key.startsWith(`${name}{`)) continue;
      if (gpuId(key) !== id) continue;
      const bytes = numberOrNull(value);
      if (bytes !== null) return bytes;
    }
  }
  return null;
}

export function vramParts(metrics, id, used = null) {
  const parts = VRAM_PART_DEFINITIONS.map(({names, ...definition}) => ({
    ...definition,
    bytes: gpuMetric(metrics, names, id),
  }));
  const named = parts.filter((part) => part.key !== "other");
  const other = parts.find((part) => part.key === "other");
  if (other.bytes === null && used !== null && named.every((part) => part.bytes !== null)) {
    other.bytes = Math.max(0, used - named.reduce((sum, part) => sum + part.bytes, 0));
  }
  return parts;
}

function formatRate(value, unit = "tok/s") {
  const rate = numberOrNull(value);
  return rate === null ? "—" : `${formatNumber(rate, 1)} ${unit}`;
}

function formatPercent(value) {
  const rate = numberOrNull(value);
  return rate === null ? "—" : `${formatNumber(rate * 100, 1, 1)}%`;
}

function sourceDetail(source, window, unit) {
  if (!source) return "no measurement";
  const labels = {
    profile: "profile",
    request: "request estimate",
    "counter steps": "scheduler counter",
    "counter tokens": "counter estimate",
  };
  return `${labels[source] || source} · ${unit} · ${formatNumber(window, 1)} s`;
}

function weightsLocation(profile, live) {
  if (typeof profile?.weights_location === "string") return profile.weights_location;
  const vramWeights = numberOrNull(live.vram_weights_bytes);
  const ramMoe = numberOrNull(live.ram_moe_offload_bytes);
  const disk = numberOrNull(live.disk_spill_bytes);
  if (vramWeights === null) return null;
  if (vramWeights > 0) return (ramMoe > 0 || disk > 0) ? "VRAM + host" : "VRAM";
  return "Host / disk";
}

export function deriveTelemetry(telemetry, model) {
  const metrics = telemetry?.metrics || {};
  const profile = telemetry?.profile || null;
  const rates = telemetry?.rates || {};
  const live = profile?.memory?.live || {};
  const vramUsed = gpuSum(metrics, "hix2_gpu_vram_used_bytes");
  const vramTotal = gpuSum(metrics, "hix2_gpu_vram_total_bytes");
  const gttUsed = gpuSum(metrics, "hix2_gpu_gtt_used_bytes");
  const gttTotal = gpuSum(metrics, "hix2_gpu_gtt_total_bytes");
  const power = gpuSum(metrics, "hix2_gpu_power_watts");
  const kvFree = numberOrNull(metrics.hix2_kv_blocks_free);
  const kvTotal = numberOrNull(metrics.hix2_kv_blocks_total);
  const kvUsed = kvFree !== null && kvTotal !== null ? Math.max(0, kvTotal - kvFree) : null;
  const kvPercent = kvUsed !== null && kvTotal > 0 ? Math.min(1, kvUsed / kvTotal) : null;
  const prefixSaved = numberOrNull(metrics.hix2_prefill_tokens_saved_total);
  const prefixComputed = numberOrNull(metrics.hix2_prefill_tokens_computed_total);
  const prefixTotal = prefixSaved !== null && prefixComputed !== null
    ? prefixSaved + prefixComputed
    : null;
  const prefixHit = prefixTotal > 0 ? prefixSaved / prefixTotal : null;
  const proposed = numberOrNull(metrics.hix2_spec_proposed_total);
  const accepted = numberOrNull(metrics.hix2_spec_accepted_total);
  const draft = proposed > 0 && accepted !== null ? accepted / proposed : null;
  const temperatures = Object.entries(metrics)
    .filter(([name]) => name.startsWith("hix2_gpu_temp_celsius{"))
    .map(([, value]) => numberOrNull(value))
    .filter((value) => value !== null);
  const expertsVram = firstNumber([
    profile?.experts_vram,
    profile?.num_experts_vram,
    live.experts_vram,
    live.num_experts_vram,
  ]);
  const vramWeights = numberOrNull(live.vram_weights_bytes);
  const ramMoe = numberOrNull(live.ram_moe_offload_bytes);
  const disk = numberOrNull(live.disk_spill_bytes);
  const moeVramMb = numberOrNull(metrics.hix2_moe_offload_vram_mb);
  const moeVram = numberOrNull(live.vram_moe_offload_bytes)
    ?? (moeVramMb !== null ? moeVramMb * 1024 * 1024 : null);
  const weights = weightsLocation(profile, live);
  const decodeWindow = numberOrNull(rates.decode_window_s);
  const prefillWindow = numberOrNull(rates.prefill_window_s);
  const decodeUnit = rates.decode_source === "counter steps" ? "steps/s" : "tok/s";
  const decodeDetail = sourceDetail(rates.decode_source, decodeWindow, decodeUnit);
  const prefillDetail = sourceDetail(rates.prefill_source, prefillWindow, "tok/s");
  const specSteps = numberOrNull(metrics.hix2_spec_steps_total);
  const tokensStep = specSteps > 0 ? numberOrNull(metrics.hix2_spec_tokens_per_step) : null;
  const moeHits = numberOrNull(metrics.hix2_moe_offload_hits_total);
  const moeMisses = numberOrNull(metrics.hix2_moe_offload_demand_misses_total);
  const moeDetail = moeHits !== null || moeMisses !== null
    ? `${formatNumber(moeHits)} hits · ${formatNumber(moeMisses)} misses`
    : "not exported";
  const vramCount = gpuCount(metrics, "hix2_gpu_vram_used_bytes");
  const monitorNote = onlineNote(telemetry?.online, profile);
  return {
    active: formatNumber(numberOrNull(metrics.hix2_requests_active)),
    waiting: formatNumber(numberOrNull(metrics.hix2_requests_waiting)),
    decode: formatRate(rates.decode_tok_s, decodeUnit),
    prefill: formatRate(rates.prefill_tok_s),
    vram: formatMemory(vramUsed, vramTotal),
    kv: formatPercent(kvPercent),
    experts: formatNumber(expertsVram),
    weights: weights || "—",
    moe: formatBytes(moeVram),
    temperature: temperatures.length ? `${formatNumber(Math.max(...temperatures), 1)} °C` : "—",
    activeDetail: "requests running",
    waitingDetail: "requests queued",
    "decode-detail": decodeDetail,
    "prefill-detail": prefillDetail,
    vramDetail: vramCount ? `${vramCount} GPU(s) · bytes` : "not exported",
    kvDetail: kvUsed !== null && kvTotal !== null
      ? `${formatNumber(kvUsed)} / ${formatNumber(kvTotal)} blocks`
      : "blocks free / total",
    expertsDetail: expertsVram !== null
      ? "profile count"
      : model?.moe_topk !== null && model?.moe_topk !== undefined
        ? `${formatNumber(model.moe_topk)} / token · VRAM count unavailable`
        : "not exported",
    weightsDetail: profile ? "profile memory" : "profiling disabled",
    moeDetail,
    temperatureDetail: "hottest GPU sensor",
    tp: formatNumber(numberOrNull(metrics.hix2_tp_world_size)),
    steps: formatNumber(numberOrNull(metrics.hix2_decode_steps_total)),
    completed: formatNumber(numberOrNull(metrics.hix2_requests_completed_total)),
    tokensStep: tokensStep === null ? "—" : formatNumber(tokensStep, 2),
    gtt: formatMemory(gttUsed, gttTotal),
    power: power === null ? "—" : `${formatNumber(power, 1)} W`,
    kvVram: formatMemory(numberOrNull(live.vram_kv_active_bytes), numberOrNull(live.vram_kv_bytes)),
    moeRam: formatBytes(ramMoe),
    moeDisk: formatBytes(disk),
    "monitor-note": monitorNote,
  };
}

function onlineNote(online, profile) {
  if (!online) return "Metrics update when hix2 is available.";
  return profile
    ? "Live metrics · Profile data is available. Rates use profile timings when available."
    : "Live metrics · Rates are estimates. Enable hix2 profiling for phase timings and memory details.";
}
