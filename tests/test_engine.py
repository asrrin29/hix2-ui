from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine import EngineError, EngineManager, discover_model_configs, read_model_config


FAKE_ENGINE = r"""import json
import os
import signal
import sys
import time

signal.signal(signal.SIGTERM, lambda signum, frame: sys.exit(0))
time.sleep(float(os.environ.get("FAKE_ENGINE_DELAY", "0")))
with open(os.environ["FAKE_ENGINE_LOG"], "a", encoding="utf-8") as stream:
    stream.write(json.dumps(sys.argv[1:]) + "\n")
    stream.flush()
if os.environ.get("FAKE_ENGINE_FAIL") == "1":
    print("engine failed", flush=True)
    raise SystemExit(7)
while True:
    time.sleep(1)
"""


class ModelConfigTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.directory = Path(self.temporary.name)

    def write(self, name: str, value: object) -> Path:
        path = self.directory / name
        path.write_text(json.dumps(value), encoding="utf-8")
        return path

    def test_discovers_json_files_and_reports_invalid_files(self) -> None:
        self.write("first.json", {"name": "First", "model": "/models/first", "flags": ["--gpus", "0"]})
        self.write("second.json", {"model": "org/second"})
        self.write("invalid.json", {"name": "Missing model"})
        (self.directory / "malformed.json").write_text("{", encoding="utf-8")
        (self.directory / "binary.json").write_bytes(b"\xff\xfe")
        (self.directory / "notes.txt").write_text("not a model", encoding="utf-8")
        nested = self.directory / "nested"
        nested.mkdir()
        (nested / "ignored.json").write_text(json.dumps({"model": "ignored"}), encoding="utf-8")

        configs, errors = discover_model_configs(self.directory)

        self.assertEqual(list(configs), ["first", "second"])
        self.assertEqual(configs["first"].flags, ("--gpus", "0"))
        self.assertEqual(len(errors), 3)
        self.assertEqual({Path(item["file"]).name for item in errors}, {"invalid.json", "malformed.json", "binary.json"})

    def test_startup_config_can_be_outside_model_directory(self) -> None:
        startup = self.write("startup.json", {"model": "/models/startup"})
        self.write("local.json", {"model": "/models/local"})
        configs, _ = discover_model_configs(self.directory, (startup,))
        self.assertEqual(set(configs), {"local", "startup"})

    def test_rejects_unsafe_or_address_overriding_flags(self) -> None:
        for flags in (["--host", "0.0.0.0"], ["--port=9000"], ["--model", "other"]):
            with self.subTest(flags=flags):
                path = self.write("invalid.json", {"model": "model", "flags": flags})
                with self.assertRaises(ValueError):
                    read_model_config(path)
        path = self.write("null.json", {"model": "model", "flags": ["--gpus", "0\x00bad"]})
        with self.assertRaises(ValueError):
            read_model_config(path)
        for value in ("  --model", "", None, 42):
            with self.subTest(value=value):
                path = self.write("invalid.json", {"model": value})
                with self.assertRaises(ValueError):
                    read_model_config(path)
        path = self.write("separator.json", {"model": "model", "flags": ["--"]})
        with self.assertRaises(ValueError):
            read_model_config(path)


class EngineManagerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.directory = Path(self.temporary.name)
        self.arguments = self.directory / "arguments.jsonl"
        self.binary = self.directory / "hix2"
        self.binary.write_text(f"#!{sys.executable}\n{FAKE_ENGINE}", encoding="utf-8")
        self.binary.chmod(0o755)
        self.environment = mock.patch.dict(os.environ, {
            "FAKE_ENGINE_LOG": str(self.arguments), "FAKE_ENGINE_DELAY": "0.1"
        })
        self.environment.start()
        self.addCleanup(self.environment.stop)
        (self.directory / "test-model.json").write_text(json.dumps({
            "name": "Test model",
            "model": "/models/test",
            "flags": ["--gpus", "0", "--kv-cache", "int8"],
        }), encoding="utf-8")

    def manager(self, probe=None, **kwargs) -> EngineManager:
        options = {
            "binary": str(self.binary),
            "model_directory": self.directory,
            "poll_interval": 0.01,
            "stop_timeout": 0.5,
            "probe": probe or (lambda *args: None),
            **kwargs,
        }
        manager = EngineManager("http://127.0.0.1:8127/v1", **options)
        self.addCleanup(manager.close)
        return manager

    def wait_for(self, predicate, timeout: float = 2) -> None:
        deadline = time.monotonic() + timeout
        while not predicate() and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertTrue(predicate())

    def test_load_starts_engine_and_unload_terminates_it(self) -> None:
        manager = self.manager(probe=lambda *args: 200 if self.arguments.exists() else None)
        result = manager.load("test-model")
        self.assertIn(result["status"], {"starting", "running"})
        self.wait_for(lambda: manager.payload()["status"] == "running")
        self.assertEqual(manager.payload()["models"], [{"id": "test-model", "name": "Test model"}])
        process_id = manager.payload()["pid"]
        self.assertIsNotNone(process_id)
        manager.unload()
        self.assertEqual(manager.payload()["status"], "stopped")
        self.assertIsNone(manager.payload()["pid"])
        with self.assertRaises(ProcessLookupError):
            os.kill(process_id, 0)
        arguments = json.loads(self.arguments.read_text(encoding="utf-8").splitlines()[0])
        self.assertEqual(arguments, [
            "serve", "/models/test", "--gpus", "0", "--kv-cache", "int8",
            "--host", "127.0.0.1", "--port", "8127",
        ])

    def test_load_replaces_a_different_running_model(self) -> None:
        (self.directory / "second.json").write_text(json.dumps({"model": "/models/test", "flags": []}), encoding="utf-8")
        manager = self.manager(probe=lambda *args: None)
        manager.load("test-model")
        first = manager.payload()["pid"]
        self.assertIsNotNone(first)
        manager.load("second")
        self.assertEqual(manager.payload()["active"], "second")
        with self.assertRaises(ProcessLookupError):
            os.kill(first, 0)

    def test_unexpected_exit_is_reported_with_engine_output(self) -> None:
        os.environ["FAKE_ENGINE_FAIL"] = "1"
        self.addCleanup(os.environ.pop, "FAKE_ENGINE_FAIL", None)
        manager = self.manager(startup_timeout=1)
        manager.load("test-model")
        self.wait_for(lambda: manager.payload()["status"] == "error")
        self.assertIn("engine failed", manager.payload()["error"])
        self.assertIn("status 7", manager.payload()["error"])

    def test_load_rejects_unknown_model_and_busy_external_api(self) -> None:
        manager = self.manager(probe=lambda *args: 200)
        with self.assertRaises(EngineError) as raised:
            manager.load("missing")
        self.assertEqual(raised.exception.status, 404)
        with self.assertRaises(EngineError) as raised:
            manager.load("test-model")
        self.assertEqual(raised.exception.status, 409)
        self.assertIsNone(manager.payload()["pid"])

    def test_startup_timeout_stops_child_and_reports_error(self) -> None:
        manager = self.manager(startup_timeout=0.05, poll_interval=0.01)
        manager.load("test-model")
        process_id = manager.payload()["pid"]
        self.assertIsNotNone(process_id)
        self.wait_for(lambda: manager.payload()["status"] == "error")
        self.assertIn("did not become ready", manager.payload()["error"])
        self.assertIsNone(manager.payload()["pid"])

    def test_missing_binary_is_reported_without_leaving_a_process(self) -> None:
        manager = self.manager(binary=str(self.directory / "missing-hix2"))
        with self.assertRaises(EngineError) as raised:
            manager.load("test-model")
        self.assertEqual(raised.exception.status, 500)
        self.assertEqual(manager.payload()["status"], "error")
        self.assertIsNone(manager.payload()["pid"])

    def test_connection_change_is_rejected_while_engine_is_running(self) -> None:
        manager = self.manager(probe=lambda *args: None)
        manager.load("test-model")
        with self.assertRaises(EngineError) as raised:
            manager.configure("http://127.0.0.1:9999/v1")
        self.assertEqual(raised.exception.status, 409)
        self.assertEqual(manager.base_url, "http://127.0.0.1:8127/v1")

    def test_model_config_startup_selects_first_config(self) -> None:
        import hix2_proxy

        config = self.directory / "startup.json"
        config.write_text(json.dumps({"model": "/models/startup"}), encoding="utf-8")
        server = mock.MagicMock()
        server.serve_forever.side_effect = KeyboardInterrupt
        manager = mock.MagicMock()
        manager.load.return_value = {"active": "startup"}
        with (
            mock.patch.object(sys, "argv", ["hix2_proxy.py", "--model-config", str(config)]),
            mock.patch.object(hix2_proxy, "EngineManager", return_value=manager),
            mock.patch.object(hix2_proxy, "make_server", return_value=server),
            mock.patch.object(hix2_proxy.signal, "signal"),
        ):
            hix2_proxy.main()
        manager.load.assert_called_once_with("startup")
        manager.close.assert_called_once_with()
        server.server_close.assert_called_once_with()

    def test_close_terminates_child(self) -> None:
        manager = self.manager(probe=lambda *args: None)
        manager.load("test-model")
        process_id = manager.payload()["pid"]
        self.assertIsNotNone(process_id)
        manager.close()
        self.assertEqual(manager.payload()["status"], "stopped")
        with self.assertRaises(ProcessLookupError):
            os.kill(process_id, 0)


if __name__ == "__main__":
    unittest.main()
