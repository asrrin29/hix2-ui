# hix2-ui

A local web interface for the [hix2 inference engine](https://github.com/BlivionIaG/hix2). The interface provides streamed chat, model selection, saved conversations, and live inference metrics. It uses the same OpenAI-compatible API as hix2 and does not require a JavaScript package installation.

## Requirements

- Python 3.10 or newer for the UI server.
- hix2 available on `PATH`, or provide its executable with `--hix2-binary`.
- An existing hix2 server for external-server mode, or a model JSON configuration for managed mode.
- A modern browser with ES modules and the Fetch API.

The UI server uses only the Python standard library. The browser modules, including Preact and the font, are included locally.

## Start

Start hix2 on port `8127`, then start the UI server.

```bash
python3 hix2_proxy.py --hix2-url http://127.0.0.1:8127/v1
```

Open `http://127.0.0.1:8123` in the browser. Use the **Connection** dialog to change the hix2 address or supply an API key. The address can also be set with `HIX2_URL`, and the key with `HIX2_API_KEY`.

### Managed engine mode

A model configuration is JSON with a `model` location and optional `name` and `flags` fields. The model can be a local path, `.hix2pack` file, or Hugging Face repository. Flags are passed directly to `hix2 serve`; no shell is involved.

```json
{
  "name": "Qwen4 35B",
  "model": "/models/Qwen4-35B-A3B-hi2-v6-4bpw",
  "flags": ["--gpus", "0", "--kv-cache", "int8"]
}
```

The UI appends `--host` and `--port` from `--hix2-url`. Configurations cannot override `--model`, `--host`, or `--port`, because those values belong to the UI connection. Managed mode requires a local HTTP URL such as `http://127.0.0.1:8127/v1`.

Local model paths are resolved relative to the JSON file. Absolute paths remain unchanged, and Hugging Face repository IDs and `hf://` specifications are passed to hix2 unchanged. Relative values for path-valued serve options, including `--hsaco-dir`, `--tokenizer`, `--cache-dir`, `--spill-dir`, and companion-model options, are also resolved relative to the JSON file. Other flags are passed unchanged.

For a standard source build at `.../zig-out/bin/hix2`, the UI starts hix2 from the checkout root so its default `zig-out/hsaco` lookup works. Other binaries retain the JSON file's directory unless `--hix2-cwd DIRECTORY` or `HIX2_CWD` is set. Use that option when a nonstandard installation stores kernels outside the standard layout. For external kernels, an absolute `--hsaco-dir /path/to/hsaco` in the JSON flags is also supported.

Pass one configuration to make it available and start it when the UI launches:

```bash
python3 hix2_proxy.py \
  --model-config /path/to/qwen4.json \
  --hix2-url http://127.0.0.1:8127/v1
```

The configuration id is its filename without `.json`. Repeat `--model-config` to add more configurations, or use `--start-model ID` to select a different discovered configuration at startup. To discover every `*.json` file directly inside a directory, use `--model-directory /path/to/configs`. Invalid files are reported in the **Engine** panel without preventing valid configurations from loading. The **Start** buttons launch a configuration, **Stop engine** terminates only the child started by the UI, and the status changes from `starting` to `running` after `/v1/models` responds. Stopping the UI also stops its managed child.

Use `--hix2-binary /path/to/hix2` when hix2 is not on `PATH`. `--startup-timeout` controls the readiness timeout in seconds. If another API already responds at the configured address, managed startup is refused instead of attempting to replace that external process.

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
- **Decode and prefill rates** use hix2's profile timings when profiling is enabled. Request timings and metric deltas provide fallbacks. Decode shows `tok/s` for token-based measurements and `steps/s` for the scheduler-counter fallback; the detail line identifies the source and unit.
- **KV cache** remains displayed as used and total blocks while hix2 exports block counts. Byte telemetry can be added when the engine provides it.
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
| `GET /api/engine` | Returns managed model configurations and process state |
| `POST /api/engine/load` | Starts the configuration identified by `modelId` |
| `POST /api/engine/unload` | Stops the UI-owned engine child |

External `/v1` requests preserve their request bodies and response formats. Buffered responses are forwarded directly. Streaming responses are forwarded as server-sent events. The proxy converts hix2's Prometheus text metrics to a JSON object. The browser reads the streamed server-sent events and renders their text deltas.

The profile endpoint requires hix2 to be started with `--profile`. Without that option, profile-dependent fields remain unavailable and the metric-based fallbacks are used.

## Tests

Run the Python and JavaScript tests with the installed runtimes.

```bash
HIX2_UI_QUIET=1 python3 -m unittest discover -s tests -p 'test_*.py' -v
node --check web/app.js
node --test tests/markdown.test.js tests/protocol.test.js tests/rates.test.js
```

The Python tests start a fake hix2 server and a fake engine executable. They do not need a GPU, hix2 installation, or model download. The JavaScript tests cover stream parsing, Markdown escaping, code formatting, phase rates, and telemetry formatting.

The optional browser test also needs Playwright Chromium and a UI server on port `8123`. Set `HIX2_UI_TEST_URL` if the server uses another address. The test uses mocked API responses and checks chat, model metadata, telemetry, and the settings dialog.

```bash
python3 hix2_proxy.py &
node --test tests/browser.test.mjs
```

## Project layout

```text
hix2_proxy.py          Standard-library HTTP server and hix2 proxy
engine.py              JSON model discovery and engine process lifecycle
web/index.html         Initial page structure
web/app.js             Browser interface and conversation state
web/app.css            Responsive interface styles
web/engine.css         Managed engine controls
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
