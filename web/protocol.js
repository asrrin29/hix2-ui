// Browser protocol parsing for hix2's OpenAI-compatible responses.
export function parseSSEChunk(buffer, onEvent) {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const events = normalized.split("\n\n");
  const remainder = events.pop() || "";
  for (const event of events) {
    const data = event.split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data || data === "[DONE]") continue;
    try {
      onEvent(JSON.parse(data));
    } catch {
      // Ignore an incomplete or non-JSON event; the next chunk completes it.
    }
  }
  return remainder;
}

export async function readEventStream(response, onEvent) {
  if (!response.ok) {
    let message = `hix2 returned HTTP ${response.status}.`;
    try {
      const body = await response.json();
      const error = body.error || body.detail;
      if (typeof error === "string") message = error;
      else if (error?.message) message = error.message;
    } catch { /* The status remains useful when the body is not JSON. */ }
    throw new Error(message);
  }
  if (!response.body) throw new Error("This browser cannot read the response stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, {stream: true});
    buffer = parseSSEChunk(buffer, onEvent);
  }
  buffer += decoder.decode();
  if (buffer.trim()) parseSSEChunk(buffer + "\n\n", onEvent);
}

export function extractDelta(chunk) {
  if (chunk.error) return {error: chunk.error};
  const choice = chunk.choices?.[0];
  const delta = choice?.delta || {};
  return {
    text: [delta.reasoning_content, delta.content]
      .filter((part) => typeof part === "string")
      .join(""),
    finish: choice?.finish_reason || null,
    usage: chunk.usage || null,
  };
}

export function formatNumber(value, maximumFractionDigits = 0, minimumFractionDigits = 0) {
  return value == null || !Number.isFinite(value)
    ? "—"
    : Number(value).toLocaleString(undefined, {maximumFractionDigits, minimumFractionDigits});
}
