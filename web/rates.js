const COUNTER_NAMES = {
  decode: "hix2_decode_steps_total",
  prefill: "hix2_prefill_tokens_computed_total",
};

const SOURCE_PRIORITY = {
  profile: 3,
  request: 2,
  "counter steps": 1,
  "counter tokens": 1,
};

function finite(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function counterDelta(previous, current, name) {
  const before = previous?.[name];
  const after = current?.[name];
  if (!finite(before) || !finite(after) || after < before) return null;
  return after - before;
}

function measuredRate(tokens, elapsed) {
  if (!finite(tokens) || !finite(elapsed) || elapsed <= 0) return null;
  return tokens / elapsed;
}

function emptyRates() {
  return {
    decode_tok_s: null,
    prefill_tok_s: null,
    decode_window_s: null,
    prefill_window_s: null,
    decode_source: null,
    prefill_source: null,
  };
}

function latestRequest(requests, predicate) {
  for (let index = requests.length - 1; index >= 0; index -= 1) {
    const request = requests[index];
    if (request && predicate(request)) return request;
  }
  return null;
}

function sourcePriority(rates, phase) {
  const source = rates?.[`${phase}_source`];
  const rate = rates?.[`${phase}_tok_s`];
  return finite(rate) && SOURCE_PRIORITY[source] ? SOURCE_PRIORITY[source] : 0;
}

export function requestRates(usage, startedAt, firstTokenAt, finishedAt) {
  const prompt = finite(usage?.prompt_tokens) ? usage.prompt_tokens : null;
  const completion = finite(usage?.completion_tokens) ? usage.completion_tokens : null;
  const cached = finite(usage?.prompt_tokens_details?.cached_tokens)
    ? usage.prompt_tokens_details.cached_tokens
    : 0;
  const prefillWindow = finite(startedAt) && finite(firstTokenAt) ? firstTokenAt - startedAt : null;
  const decodeWindow = finite(firstTokenAt) && finite(finishedAt) ? finishedAt - firstTokenAt : null;
  const prefillTokens = prompt !== null ? Math.max(0, prompt - cached) : null;
  const decodeIntervals = completion !== null ? Math.max(0, completion - 1) : null;
  return {
    decode_tok_s: decodeIntervals > 0 ? measuredRate(decodeIntervals, decodeWindow) : null,
    prefill_tok_s: prefillTokens !== null ? measuredRate(prefillTokens, prefillWindow) : null,
    decode_window_s: decodeWindow,
    prefill_window_s: prefillWindow,
    decode_source: decodeIntervals > 0 && decodeWindow > 0 ? "request" : null,
    prefill_source: prefillTokens !== null && prefillWindow > 0 ? "request" : null,
  };
}

export function counterRates(previous, current, previousAt, currentAt) {
  const elapsed = finite(previousAt) && finite(currentAt) ? currentAt - previousAt : null;
  if (elapsed === null || elapsed <= 0) return emptyRates();
  const decodeSteps = counterDelta(previous, current, COUNTER_NAMES.decode);
  const prefillTokens = counterDelta(previous, current, COUNTER_NAMES.prefill);
  return {
    decode_tok_s: decodeSteps === null ? null : measuredRate(decodeSteps, elapsed),
    prefill_tok_s: prefillTokens === null ? null : measuredRate(prefillTokens, elapsed),
    decode_window_s: elapsed,
    prefill_window_s: elapsed,
    decode_source: decodeSteps === null ? null : "counter steps",
    prefill_source: prefillTokens === null ? null : "counter tokens",
  };
}

export function mergeRates(current, previous) {
  const result = emptyRates();
  for (const phase of ["decode", "prefill"]) {
    // Profile timings are the most precise. Request estimates exclude queueing.
    // Counter deltas are fallbacks and decode counters count scheduler steps.
    const selected = sourcePriority(previous, phase) > sourcePriority(current, phase)
      ? previous
      : current;
    for (const suffix of ["tok_s", "window_s", "source"]) {
      const key = `${phase}_${suffix}`;
      result[key] = selected?.[key] ?? null;
    }
  }
  return result;
}

export function profileRates(profile) {
  const requests = Array.isArray(profile?.requests) ? profile.requests : [];
  const decodeRequest = latestRequest(requests, (request) => (
    finite(request.output_tokens) && request.output_tokens > 1
    && finite(request.decode_ms) && request.decode_ms > 0
  ));
  const prefillRequest = latestRequest(requests, (request) => (
    finite(request.uncached_tokens) && finite(request.prefill_ms) && request.prefill_ms > 0
  ));
  // hix2 measures decode from the first token to the last token. N output
  // tokens therefore span N - 1 decode intervals, not N intervals.
  const decodeIntervals = decodeRequest ? decodeRequest.output_tokens - 1 : null;
  const decodeMs = decodeRequest?.decode_ms ?? null;
  const prefillMs = prefillRequest?.prefill_ms ?? null;
  const prefillTokens = prefillRequest?.uncached_tokens ?? null;
  return {
    decode_tok_s: decodeIntervals > 0 ? measuredRate(decodeIntervals, decodeMs / 1000) : null,
    prefill_tok_s: prefillTokens !== null ? measuredRate(prefillTokens, prefillMs / 1000) : null,
    decode_window_s: decodeMs > 0 ? decodeMs / 1000 : null,
    prefill_window_s: prefillMs > 0 ? prefillMs / 1000 : null,
    decode_source: decodeRequest ? "profile" : null,
    prefill_source: prefillRequest ? "profile" : null,
  };
}
