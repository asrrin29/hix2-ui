# hix2-ui

A local web interface for the [hix2 inference engine](https://github.com/BlivionIaG/hix2). The interface provides streamed chat, model selection, saved conversations, and live inference metrics. It uses the same OpenAI-compatible API as hix2 and does not require a JavaScript package installation.

## Requirements

- Python 3.10 or newer for the UI server.
- A running hix2 server with its OpenAI-compatible API enabled.
- A modern browser with ES modules and the Fetch API.

The UI server uses only the Python standard library. The browser modules, including Preact and the font, are included locally.

## Start

Start hix2 first. Its default HTTP port is `8000`.

```bash
python3 hix2_proxy.py --hix2-url http://127.0.0.1:8000/v1
```

Open `http://127.0.0.1:8081` in the browser. Use the **Connection** dialog to change the hix2 address or supply an API key. The address can also be set with `HIX2_URL`, and the key with `HIX2_API_KEY`.

```bash
HIX2_URL=http://127.0.0.1:8000/v1 \
HIX2_API_KEY=optional-key \
python3 hix2_proxy.py --host 127.0.0.1 --port 8081
```

The proxy listens on `127.0.0.1` by default. Use a different host only when the UI should be reachable from another machine or container.

## Interface

- **Conversations** are saved in the browser's local storage. They are not sent to a database.
- **Inference** reads hix2's Prometheus metrics every two seconds. Metrics that hix2 does not export remain unavailable.
- **Connection** changes the upstream API address without restarting the UI server.
- **Code blocks** in an answer can be copied, wrapped, downloaded, or previewed when they contain a complete HTML page.

## API proxy

The browser uses same-origin routes so it does not need to handle cross-origin requests directly.

| UI route | hix2 route |
| --- | --- |
| `GET /api/models` | `GET /v1/models` |
| `GET /api/metrics` | `GET /metrics` |
| `POST /api/chat` | `POST /v1/chat/completions` with streaming enabled |
| `POST /api/chat-nonstream` | `POST /v1/chat/completions` with streaming disabled |
| `POST /api/config` | Updates the proxy's upstream address and API key |

The proxy converts hix2's Prometheus text metrics to a JSON object. The browser reads the streamed server-sent events and renders their text deltas.

## Tests

Run the Python and JavaScript tests with the installed runtimes.

```bash
python3 -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.js
```

The Python tests start a fake hix2 server. They do not need a GPU or a model download. The JavaScript tests cover stream parsing, Markdown escaping, and code formatting.

The optional browser test also needs Playwright Chromium and a UI server on port `8081`. Set `HIX2_UI_TEST_URL` if the server uses another address. The test uses mocked API responses and checks chat, model selection, and the settings dialog.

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
web/protocol.js        Server-sent event parsing
web/maya/              Maya-derived rendering modules and local assets
tests/                 Proxy and browser protocol tests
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
