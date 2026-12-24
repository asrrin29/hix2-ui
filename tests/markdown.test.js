import assert from "node:assert/strict";
import test from "node:test";
import {markdown} from "../web/maya/md.js";

// The renderer imports browser helpers but does not access the DOM until a
// code block's controls are used. These tests cover the escaping boundary.
globalThis.document = {createElement: () => ({})};

test("Markdown escapes raw HTML and preserves formatting", () => {
  const rendered = markdown("<img src=x onerror=alert(1)> **bold** [safe](https://example.com)");
  assert.ok(!rendered.includes("<img"));
  assert.ok(rendered.includes("&lt;img"));
  assert.ok(rendered.includes("<strong>bold</strong>"));
  assert.ok(rendered.includes('href="https://example.com"'));
});

test("Markdown retains complete code blocks", () => {
  const rendered = markdown("```python\nprint('hello')\n```");
  assert.ok(rendered.includes('data-lang="python"'));
  assert.ok(rendered.includes("print"));
  assert.ok(rendered.includes("hello"));
});
