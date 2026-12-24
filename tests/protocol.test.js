import assert from "node:assert/strict";
import test from "node:test";
import {extractDelta, formatNumber, parseSSEChunk, readEventStream} from "../web/protocol.js";

function streamResponse(chunks, ok = true, status = 200) {
  const encoder = new TextEncoder();
  return {
    ok,
    status,
    async json() { return {error: "upstream failed"}; },
    body: {
      getReader() {
        let index = 0;
        return {
          async read() {
            return index < chunks.length
              ? {done: false, value: encoder.encode(chunks[index++])}
              : {done: true, value: undefined};
          },
        };
      },
    },
  };
}

test("SSE parser handles fragmented events, CRLF, comments, and DONE", () => {
  const events = [];
  let buffer = "data: {\"choices\":";
  buffer = parseSSEChunk(buffer, (event) => events.push(event));
  assert.equal(buffer, "data: {\"choices\":");
  buffer = parseSSEChunk(buffer + " []}\r\n\r\ndata: [DONE]\n\n", (event) => events.push(event));
  assert.equal(buffer, "");
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], {choices: []});
});

test("readEventStream reads partial network chunks and final usage", async () => {
  const chunks = [
    'data: {"choices":[{"delta":{"reasoning_content":"Think", "content":"Hello"}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
  ];
  const events = [];
  await readEventStream(streamResponse(chunks), (event) => events.push(event));
  assert.equal(events.length, 3);
  const first = extractDelta(events[0]);
  assert.equal(first.text, "ThinkHello");
  assert.equal(first.finish, null);
  assert.equal(extractDelta(events[1]).finish, "stop");
  assert.deepEqual(extractDelta(events[2]).usage, {prompt_tokens: 2, completion_tokens: 1});
});

test("readEventStream reports an upstream error", async () => {
  await assert.rejects(
    readEventStream(streamResponse([], false, 503), () => {}),
    /upstream failed/,
  );
});

test("delta extraction handles absent choices and errors", () => {
  assert.deepEqual(extractDelta({error: "offline"}), {error: "offline"});
  assert.deepEqual(extractDelta({choices: []}), {text: "", finish: null, usage: null});
});

test("number formatting handles missing and fractional values", () => {
  assert.equal(formatNumber(null), "—");
  assert.equal(formatNumber(1234.56, 1), "1,234.6");
});
