# hix2-ui

A local web interface for the [hix2 inference engine](https://github.com/BlivionIaG/hix2). The interface provides streamed chat, model selection, saved conversations, and live inference metrics. It uses the same OpenAI-compatible API as hix2 and does not require a JavaScript package installation.

## Requirements

- Python 3.10 or newer for the UI server.
- A running hix2 server with its OpenAI-compatible API enabled.
- A modern browser with ES modules and the Fetch API.

The UI server uses only the Python standard library. The browser modules, including Preact and the font, are included locally.

## Start

Start hix2 on port `8127`, then start the UI server.

```bash
python3 hix2_proxy.py --hix2-url http://127.0.0.1:8127/v1
```

Open `http://127.0.0.1:8123` in the browser. Use the **Connection** dialog to change the hix2 address or supply an API key. The address can also be set with `HIX2_URL`, and the key with `HIX2_API_KEY`.

```bash
HIX2_URL=http://127.0.0.1:8127/v1 \
HIX2_API_KEY=optional-key \
python3 hix2_proxy.py --host 127.0.0.1 --port 8123
```

The proxy listens on `127.0.0.1` by default. Use a different host only when the UI should be reachable from another machine or container.

## Interface

- **Inference** is the default tab and uses the full page for live monitoring.
- **Chat** is a second tab with saved conversations and the message composer.
- **Conversations** are saved in the browser's local storage. They are not sent to a database.
- **Inference** reads hix2's Prometheus metrics every two seconds. Metrics that hix2 does not export remain unavailable.
- **Decode and prefill rates** use hix2's profile timings when profiling is enabled. Request timings and metric deltas provide fallbacks.
- **Connection** changes the upstream API address without restarting the UI server.
- **Code blocks** in an answer can be copied, wrapped, downloaded, or previewed when they contain a complete HTML page.

The monitor reads GPU memory, GTT memory, power, temperature, KV-cache usage, expert offload, and weight placement where hix2 exports them. The VRAM graph shows exact used and total bytes for each GPU. Until hix2 exports per-GPU subsystem gauges, KV cache, experts, weights, vision tower, and other memory are marked unavailable. The model's `moe_topk` value describes experts selected per token. It is not a count of experts in VRAM.

## API proxy

The browser uses same-origin routes so it does not need to handle cross-origin requests directly.

| UI route | hix2 route |
| --- | --- |
| `GET /v1/models` | `GET /v1/models` |
| `POST /v1/...` | The corresponding OpenAI-compatible request |
| `GET /api/models` | `GET /v1/models` |
| `GET /api/metrics` | `GET /v1/metrics` |
| `GET /api/profile` | `GET /v1/debug/profile` |
| `POST /api/chat` | `POST /v1/chat/completions` with streaming enabled |
| `POST /api/chat-nonstream` | `POST /v1/chat/completions` with streaming disabled |
| `POST /api/config` | Updates the proxy's upstream address and API key |

External `/v1` requests preserve their request bodies and response formats. Buffered responses are forwarded directly. Streaming responses are forwarded as server-sent events. The proxy converts hix2's Prometheus text metrics to a JSON object. The browser reads the streamed server-sent events and renders their text deltas.

The profile endpoint requires hix2 to be started with `--profile`. Without that option, profile-dependent fields remain unavailable and the metric-based fallbacks are used.

## Tests

Run the Python and JavaScript tests with the installed runtimes.

```bash
HIX2_UI_QUIET=1 python3 -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.js
```

The Python tests start a fake hix2 server. They do not need a GPU or a model download. The JavaScript tests cover stream parsing, Markdown escaping, code formatting, phase rates, and telemetry formatting.

The optional browser test also needs Playwright Chromium and a UI server on port `8123`. Set `HIX2_UI_TEST_URL` if the server uses another address. The test uses mocked API responses and checks chat, model metadata, telemetry, and the settings dialog.

```bash
python3 hix2_proxy.py &
node --test tests/browser.test.mjs
```

## Project layout

```text
hix2_proxy.py          Standard-library HTTP server and hix2 proxy
web/index.html         Initial page structure
web/app.js             Browser interface and conversation state
web/app.css            Responsive interface styles
web/protocol.js        Server-sent event parsing and number formatting
web/rates.js           Profile, request, and counter rate calculations
web/telemetry.js       Telemetry formatting and unavailable-value handling
web/maya/              Maya-derived rendering modules and local assets
tests/                 Proxy, rate, protocol, and browser tests
.agent/                Session resume state
```

## Licenses

The new UI and proxy code are distributed under the **Apache License 2.0**, matching hix2. The full license is in `LICENSE`.

Selected browser modules are derived from [Project Maya](https://github.com/mw00/project-maya), which is distributed under the **MIT License**. Their notices are retained in `LICENSE.maya-mit`. Preact and htm retain their own notices in `web/maya/preact.js`. The Lucide icons retain the ISC notice in `web/maya/LICENSE.lucide.txt`. The Outfit font retains the SIL Open Font License in `web/maya/fonts/OFL.txt`.

These derivative notices do not change the license of the new hix2 UI code. Each derivative component remains under its own license.

## Reference revisions

- hix2: `9770c83eb51e98a362e4e610662f2580983fb8dd`
- Project Maya: `00655481ce2b0689ab1c2e8d67034dc5701d6511`

The UI is a separate project. It does not include the hix2 or Project Maya source trees.
