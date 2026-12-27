"""Serve the hix2 web interface and relay its OpenAI-compatible API.

The browser uses same-origin /api routes. This avoids CORS differences between
hix2 deployments and keeps credentials and connection settings in one place.
"""
from __future__ import annotations

import argparse
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import signal
import threading
from typing import Any
from urllib import error, parse, request

from engine import EngineError, EngineManager

STATIC_ROOT = Path(__file__).resolve().parent / "web"
DEFAULT_HIX2_URL = "http://127.0.0.1:8127/v1"
MAX_BODY_BYTES = 8 * 1024 * 1024
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".woff2": "font/woff2",
}


class UpstreamError(Exception):
    """An hix2 request could not be completed."""


def normalize_base_url(value: str) -> str:
    """Return an API base URL without a trailing slash."""
    value = value.strip().rstrip("/")
    parsed = parse.urlsplit(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("The hix2 address must be an absolute HTTP or HTTPS URL.")
    if parsed.query or parsed.fragment:
        raise ValueError("The hix2 address cannot contain a query or fragment.")
    return value


def parse_metrics(text: str) -> dict[str, float]:
    """Parse Prometheus samples, ignoring comments and malformed lines.

    Labelled series are retained under their complete metric and label name.
    Repeated samples for one series use the latest value, matching a scrape's
    last observation rather than silently summing gauges.
    """
    metrics: dict[str, float] = {}
    sample = re.compile(
        r"^([a-zA-Z_:][a-zA-Z0-9_:]*(?:\{[^}]*\})?)\s+"
        r"([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?|[-+]?Inf|NaN)$"
    )
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        match = sample.match(line.strip())
        if not match:
            continue
        try:
            metrics[match.group(1)] = float(match.group(2))
        except ValueError:
            continue
    return metrics


def relay_response(
    base_url: str,
    path: str,
    *,
    body: bytes = b"",
    api_key: str = "",
    timeout: float = 120.0,
    stream: bool = False,
) -> tuple[int, str, bytes]:
    """Relay one buffered API request and preserve its status and content type."""
    upstream_path = "/chat/completions" if path == "/chat" else path
    is_telemetry = upstream_path in {"/metrics", "/debug/profile"}
    parsed = parse.urlsplit(base_url)
    prefix = parsed.path.rstrip("/")
    if is_telemetry:
        paths = [f"{prefix}{upstream_path}"]
        if prefix:
            paths.append(upstream_path)
    else:
        paths = [f"{base_url}{upstream_path}"]
    headers = {
        "Accept": "text/event-stream" if stream else "application/json",
        "Content-Type": "application/json",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    last_error = None
    for index, route in enumerate(paths):
        url = route if index == 0 and not is_telemetry else parse.urlunsplit((parsed.scheme, parsed.netloc, route, "", ""))
        req = request.Request(url, data=body or None, headers=headers, method="POST" if body else "GET")
        try:
            with request.urlopen(req, timeout=timeout) as response:
                return response.status, response.headers.get_content_type(), response.read()
        except error.HTTPError as exc:
            if exc.code != 404 or index == len(paths) - 1:
                last_error = exc
                break
        except (error.URLError, TimeoutError, OSError) as exc:
            last_error = exc
            break
    if isinstance(last_error, error.HTTPError):
        try:
            detail = json.loads(last_error.read().decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            detail = None
        if isinstance(detail, dict):
            message = detail.get("error", detail.get("detail", detail))
            if isinstance(message, dict):
                message = message.get("message", message)
        else:
            message = detail
        if not isinstance(message, str) or not message:
            message = f"hix2 returned HTTP {last_error.code}."
        return last_error.code, "application/json", json.dumps({"error": message}).encode()
    reason = getattr(last_error, "reason", last_error)
    message = f"Cannot reach hix2 at {base_url}. Start hix2 or check the address. ({reason})"
    return 502, "application/json", json.dumps({"error": message}).encode()


def relay_stream(
    base_url: str,
    body: dict[str, Any] | bytes,
    *,
    path: str = "/chat/completions",
    api_key: str = "",
    timeout: float = 120.0,
) -> Iterator[bytes]:
    """Yield hix2 SSE events as they arrive, including partial network chunks."""
    url = f"{base_url}{path}"
    headers = {
        "Accept": "text/event-stream",
        "Content-Type": "application/json",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    payload = json.dumps(body).encode("utf-8") if isinstance(body, dict) else body
    req = request.Request(url, data=payload, headers=headers, method="POST")
    try:
        with request.urlopen(req, timeout=timeout) as response:
            while chunk := response.read(1):
                yield chunk
    except error.HTTPError as exc:
        try:
            detail = json.loads(exc.read().decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            detail = None
        message = detail.get("error", detail.get("detail", str(exc))) if isinstance(detail, dict) else str(exc)
        event = {"error": message if isinstance(message, str) else str(message)}
        yield f"data: {json.dumps(event)}\n\n".encode()
    except (error.URLError, TimeoutError, OSError) as exc:
        reason = getattr(exc, "reason", exc)
        event = {"error": f"Cannot reach hix2 at {base_url}. ({reason})"}
        yield f"data: {json.dumps(event)}\n\n".encode()


class UIRequestHandler(BaseHTTPRequestHandler):
    """Serve static files and relay API calls for one UI server."""

    server_version = "Hix2UI/1.0"
    base_url = DEFAULT_HIX2_URL
    api_key = ""
    engine_manager: EngineManager | None = None

    def log_message(self, format: str, *args: Any) -> None:
        if os.environ.get("HIX2_UI_QUIET") != "1":
            super().log_message(format, *args)

    def send_bytes(self, status: int, content_type: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, status: int, value: Any) -> None:
        self.send_bytes(status, "application/json", json.dumps(value).encode())

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        path = parse.urlsplit(self.path).path
        if path == "/api/engine":
            if self.engine_manager is None:
                self.send_json(503, {"error": "Managed engine support is not configured."})
                return
            self.send_json(200, self.engine_manager.payload())
            return
        if path.startswith("/v1/"):
            status, content_type, body = relay_response(
                self.base_url, path[3:], api_key=self.api_key
            )
            self.send_bytes(status, content_type, body)
            return
        if path == "/api/models":
            status, content_type, body = relay_response(
                self.base_url, "/models", api_key=self.api_key
            )
            self.send_bytes(status, content_type, body)
            return
        if path in {"/api/metrics", "/api/profile"}:
            upstream_path = "/metrics" if path == "/api/metrics" else "/debug/profile"
            status, content_type, body = relay_response(
                self.base_url, upstream_path, api_key=self.api_key
            )
            if status != 200:
                self.send_bytes(status, content_type, body)
                return
            if path == "/api/profile":
                try:
                    profile = json.loads(body)
                except ValueError:
                    self.send_json(502, {"error": "hix2 returned an invalid profile."})
                    return
                self.send_json(200, profile)
                return
            metrics = parse_metrics(body.decode("utf-8", errors="replace"))
            self.send_json(200, metrics)
            return
        if path.startswith("/api/"):
            self.send_json(404, {"error": "Unknown UI API route."})
            return
        self.serve_static(path)

    def do_POST(self) -> None:
        path = parse.urlsplit(self.path).path
        if path.startswith("/v1/"):
            self.forward_external_post(path)
            return
        if path in {"/api/engine/load", "/api/engine/unload"}:
            self.handle_engine_request(path)
            return
        if path not in {"/api/chat", "/api/chat-nonstream", "/api/config"}:
            self.send_json(404, {"error": "Unknown UI API route."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(400, {"error": "Invalid Content-Length."})
            return
        if length <= 0 or length > MAX_BODY_BYTES:
            self.send_json(413, {"error": "The chat request is empty or too large."})
            return
        body_bytes = self.rfile.read(length)
        try:
            body = json.loads(body_bytes)
        except ValueError:
            self.send_json(400, {"error": "The chat request must be valid JSON."})
            return
        if path == "/api/config":
            if not isinstance(body, dict) or not isinstance(body.get("endpoint"), str):
                self.send_json(400, {"error": "A hix2 endpoint is required."})
                return
            try:
                endpoint = normalize_base_url(body["endpoint"])
            except ValueError as exc:
                self.send_json(400, {"error": str(exc)})
                return
            api_key = body.get("apiKey", "")
            if not isinstance(api_key, str):
                self.send_json(400, {"error": "The API key must be a string."})
                return
            try:
                if self.engine_manager is not None:
                    self.engine_manager.configure(endpoint, api_key)
            except EngineError as exc:
                self.send_json(exc.status, {"error": str(exc)})
                return
            type(self).base_url = endpoint
            type(self).api_key = api_key
            self.send_json(200, {"endpoint": endpoint, "apiKey": api_key})
            return
        if not isinstance(body, dict) or not isinstance(body.get("messages"), list):
            self.send_json(400, {"error": "The chat request requires a messages array."})
            return
        if not body.get("model"):
            self.send_json(400, {"error": "Select a model before sending the message."})
            return
        if path == "/api/chat-nonstream":
            body["stream"] = False
            status, content_type, response_body = relay_response(
                self.base_url, "/chat", body=json.dumps(body).encode(), api_key=self.api_key
            )
            self.send_bytes(status, content_type, response_body)
            return

        body["stream"] = True
        body.setdefault("stream_options", {})["include_usage"] = True
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        for chunk in relay_stream(self.base_url, body, api_key=self.api_key):
            self.wfile.write(chunk)
            self.wfile.flush()

    def handle_engine_request(self, path: str) -> None:
        if self.engine_manager is None:
            self.send_json(503, {"error": "Managed engine support is not configured."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 1024:
                self.send_json(400, {"error": "A JSON request body is required."})
                return
            body = json.loads(self.rfile.read(length))
        except (ValueError, json.JSONDecodeError):
            self.send_json(400, {"error": "The engine request must be valid JSON."})
            return
        try:
            if path == "/api/engine/load":
                if not isinstance(body, dict) or not isinstance(body.get("modelId"), str):
                    self.send_json(400, {"error": "A modelId is required."})
                    return
                result = self.engine_manager.load(body["modelId"])
            else:
                result = self.engine_manager.unload()
            self.send_json(200, result)
        except EngineError as exc:
            self.send_json(exc.status, {"error": str(exc)})

    def forward_external_post(self, path: str) -> None:
        """Forward an external OpenAI-compatible request without changing its body."""
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(400, {"error": "Invalid Content-Length."})
            return
        if length <= 0 or length > MAX_BODY_BYTES:
            self.send_json(413, {"error": "The request is empty or too large."})
            return
        body = self.rfile.read(length)
        is_stream = False
        try:
            payload = json.loads(body)
            is_stream = isinstance(payload, dict) and payload.get("stream") is True
        except ValueError:
            pass
        if is_stream:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            payload = json.loads(body)
            for chunk in relay_stream(
                self.base_url, payload, path=path[3:], api_key=self.api_key
            ):
                self.wfile.write(chunk)
                self.wfile.flush()
            return
        status, content_type, response_body = relay_response(
            self.base_url,
            path[3:],
            body=body,
            api_key=self.api_key,
        )
        self.send_bytes(status, content_type, response_body)

    def serve_static(self, path: str) -> None:
        relative = "index.html" if path in {"", "/"} else path.lstrip("/")
        candidate = (STATIC_ROOT / relative).resolve()
        try:
            candidate.relative_to(STATIC_ROOT.resolve())
        except ValueError:
            self.send_json(404, {"error": "Not found."})
            return
        if not candidate.is_file():
            self.send_json(404, {"error": "Not found."})
            return
        content_type = CONTENT_TYPES.get(candidate.suffix, "application/octet-stream")
        self.send_bytes(200, content_type, candidate.read_bytes())


def make_server(
    host: str,
    port: int,
    base_url: str,
    api_key: str,
    engine_manager: EngineManager | None = None,
) -> ThreadingHTTPServer:
    """Create a UI server with an explicit upstream configuration."""
    handler = type("ConfiguredUIRequestHandler", (UIRequestHandler,), {})
    handler.base_url = normalize_base_url(base_url)
    handler.api_key = api_key
    handler.engine_manager = engine_manager
    server = ThreadingHTTPServer((host, port), handler)
    server.daemon_threads = True
    server.engine_manager = engine_manager
    return server


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve the hix2 browser interface.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8123)
    parser.add_argument("--hix2-url", default=os.environ.get("HIX2_URL", DEFAULT_HIX2_URL))
    parser.add_argument("--api-key", default=os.environ.get("HIX2_API_KEY", ""))
    parser.add_argument(
        "--model-config",
        action="append",
        default=[],
        metavar="FILE.json",
        help="Model JSON to make available and start at UI startup. Repeat to add more configurations.",
    )
    parser.add_argument("--start-model", metavar="ID", help="Start this model configuration when the UI starts.")
    parser.add_argument("--hix2-binary", default=os.environ.get("HIX2_BINARY", "hix2"))
    parser.add_argument(
        "--hix2-cwd",
        default=os.environ.get("HIX2_CWD"),
        metavar="DIRECTORY",
        help="Working directory for hix2; defaults to its source root when using zig-out/bin/hix2.",
    )
    parser.add_argument(
        "--model-directory",
        default=os.environ.get("HIX2_MODEL_DIRECTORY"),
        help="Optional directory scanned for model JSON files.",
    )
    parser.add_argument("--startup-timeout", type=float, default=300.0, help="Seconds to wait for engine readiness.")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    if args.startup_timeout <= 0:
        parser.error("--startup-timeout must be greater than zero")
    base_url = normalize_base_url(args.hix2_url)
    manager = EngineManager(
        base_url,
        args.api_key,
        binary=args.hix2_binary,
        working_directory=args.hix2_cwd,
        model_directory=args.model_directory,
        extra_config_paths=tuple(args.model_config),
        startup_timeout=args.startup_timeout,
    )
    server = make_server(args.host, args.port, base_url, args.api_key, manager)
    stopping = False

    def stop_server(signum: int, frame: object) -> None:
        nonlocal stopping
        if stopping:
            return
        stopping = True
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop_server)
    signal.signal(signal.SIGINT, stop_server)
    print(f"hix2 UI: http://{args.host}:{args.port}")
    print(f"hix2 API: {base_url}")
    if args.model_directory:
        print(f"Model directory: {Path(args.model_directory).expanduser().resolve()}")
    try:
        startup_id = args.start_model or (
            str(Path(args.model_config[0]).expanduser().resolve().stem) if args.model_config else None
        )
        if startup_id:
            config = manager.load(startup_id)
            print(f"Starting model: {config['active']}")
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    except EngineError as exc:
        parser.error(str(exc))
    finally:
        server.server_close()
        manager.close()


if __name__ == "__main__":
    main()
