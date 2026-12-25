from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import threading
import unittest
from urllib import request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import hix2_proxy


class FakeHix2Handler(BaseHTTPRequestHandler):
    requests: list[tuple[str, str, str]] = []

    def log_message(self, format: str, *args) -> None:
        pass

    def reply(self, body: bytes, content_type: str = "application/json") -> None:
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        type(self).requests.append((self.command, self.path, self.headers.get("Authorization", "")))
        if self.path == "/v1/models":
            self.reply(json.dumps({"data": [{"id": "test-model", "object": "model"}]}).encode())
        elif self.path == "/metrics":
            self.reply(
                b'# TYPE hix2_requests_active gauge\nhix2_requests_active 2\n'
                b'hix2_gpu_temp_celsius{gpu="0",sensor="edge"} 61.25\n'
                b'malformed sample\n',
                "text/plain",
            )
        else:
            self.send_error(404)

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length))
        type(self).requests.append((self.command, self.path, self.headers.get("Authorization", "")))
        if self.path not in {"/v1/chat/completions", "/v1/chat"}:
            self.send_error(404)
            return
        chunks = [
            b'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
            b'data: {"choices":[{"delta":{"content":" world"}}],"finish_reason":"stop"}}\n\n',
            b'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n',
            b"data: [DONE]\n\n",
        ]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for chunk in chunks:
            self.wfile.write(chunk)
            self.wfile.flush()


class ProxyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.fake = ThreadingHTTPServer(("127.0.0.1", 0), FakeHix2Handler)
        cls.fake_thread = threading.Thread(target=cls.fake.serve_forever, daemon=True)
        cls.fake_thread.start()
        fake_url = f"http://127.0.0.1:{cls.fake.server_port}/v1"
        cls.ui = hix2_proxy.make_server("127.0.0.1", 0, fake_url, "secret")
        cls.ui_thread = threading.Thread(target=cls.ui.serve_forever, daemon=True)
        cls.ui_thread.start()
        cls.ui_url = f"http://127.0.0.1:{cls.ui.server_port}"

    @classmethod
    def tearDownClass(cls) -> None:
        cls.ui.shutdown()
        cls.fake.shutdown()
        cls.ui.server_close()
        cls.fake.server_close()
        cls.ui_thread.join()
        cls.fake_thread.join()

    def setUp(self) -> None:
        FakeHix2Handler.requests.clear()
        handler = self.ui.RequestHandlerClass
        handler.base_url = f"http://127.0.0.1:{self.fake.server_port}/v1"
        handler.api_key = "secret"

    def get(self, path: str):
        with request.urlopen(self.ui_url + path, timeout=3) as response:
            return response.status, response.headers.get_content_type(), response.read()

    def post(self, path: str, value: dict):
        req = request.Request(
            self.ui_url + path,
            data=json.dumps(value).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with request.urlopen(req, timeout=3) as response:
            return response.status, response.headers.get_content_type(), response.read()

    def test_models_and_metrics_use_hix2_routes(self) -> None:
        status, _, body = self.get("/api/models")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["data"][0]["id"], "test-model")
        status, content_type, body = self.get("/api/metrics")
        self.assertEqual(status, 200)
        self.assertEqual(content_type, "application/json")
        metrics = json.loads(body)
        self.assertEqual(metrics["hix2_requests_active"], 2)
        self.assertIn('hix2_gpu_temp_celsius{gpu="0",sensor="edge"}', metrics)
        self.assertEqual(
            FakeHix2Handler.requests,
            [("GET", "/v1/models", "Bearer secret"), ("GET", "/metrics", "Bearer secret")],
        )

    def test_static_files_are_served_without_directory_traversal(self) -> None:
        status, content_type, body = self.get("/")
        self.assertEqual(status, 200)
        self.assertEqual(content_type, "text/html")
        self.assertIn(b"hix2", body)
        status, content_type, _ = self.get("/maya/preact.js")
        self.assertEqual(status, 200)
        self.assertEqual(content_type, "text/javascript")
        with self.assertRaises(Exception) as raised:
            self.get("/%2e%2e/hix2_proxy.py")
        self.assertIn("404", str(raised.exception))

    def test_non_streaming_chat_forwards_messages_and_key(self) -> None:
        value = {"model": "test-model", "messages": [{"role": "user", "content": "Hi"}]}
        status, _, body = self.post("/api/chat-nonstream", value)
        self.assertEqual(status, 200)
        self.assertIn(b"Hello", body)
        self.assertEqual(FakeHix2Handler.requests[-1][1], "/v1/chat/completions")
        self.assertEqual(FakeHix2Handler.requests[-1][2], "Bearer secret")

    def test_streaming_chat_preserves_sse_and_usage(self) -> None:
        value = {"model": "test-model", "messages": [{"role": "user", "content": "Hi"}]}
        status, content_type, body = self.post("/api/chat", value)
        self.assertEqual(status, 200)
        self.assertEqual(content_type, "text/event-stream")
        text = body.decode()
        self.assertIn('"content":"Hello"', text)
        self.assertIn('"completion_tokens":2', text)
        self.assertTrue(text.endswith("data: [DONE]\n\n"))

    def test_configuration_validation_and_update(self) -> None:
        status, _, body = self.post(
            "/api/config", {"endpoint": "http://127.0.0.1:9999/v1/", "apiKey": "new"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["endpoint"], "http://127.0.0.1:9999/v1")
        handler = self.ui.RequestHandlerClass
        self.assertEqual(handler.api_key, "new")
        self.assertEqual(handler.base_url, "http://127.0.0.1:9999/v1")
        handler.base_url = f"http://127.0.0.1:{self.fake.server_port}/v1"
        handler.api_key = "secret"

    def test_normalize_base_url(self) -> None:
        self.assertEqual(hix2_proxy.normalize_base_url(" http://localhost:8128/v1/ "), "http://localhost:8128/v1")
        for invalid in ("localhost:8128/v1", "ftp://localhost/v1", "http://localhost/v1?x=1"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                hix2_proxy.normalize_base_url(invalid)

    def test_metric_parser_handles_labels_exponents_and_duplicates(self) -> None:
        metrics = hix2_proxy.parse_metrics(
            '# comment\nhix2_requests_active 1\nhix2_requests_active 3\n'
            'hix2_http_errors_total{code="400"} 2.5e1\ninvalid\n'
        )
        self.assertEqual(metrics["hix2_requests_active"], 3)
        self.assertEqual(metrics['hix2_http_errors_total{code="400"}'], 25)
        self.assertEqual(len(metrics), 2)

    def test_unreachable_hix2_returns_descriptive_502(self) -> None:
        status, content_type, body = hix2_proxy.relay_response(
            "http://127.0.0.1:1/v1", "/models", timeout=0.1
        )
        self.assertEqual(status, 502)
        self.assertEqual(content_type, "application/json")
        self.assertIn("Cannot reach hix2", json.loads(body)["error"])


if __name__ == "__main__":
    unittest.main()
