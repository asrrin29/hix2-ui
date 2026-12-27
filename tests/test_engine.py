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
from engine import EngineError, EngineManager, default_engine_cwd, discover_model_configs, read_model_config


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
cwd_log = os.environ.get("FAKE_ENGINE_CWD_LOG")
if cwd_log:
    with open(cwd_log, "w", encoding="utf-8") as stream:
        stream.write(os.getcwd())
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
        self.assertEqual(configs["second"].model, "org/second")
        self.assertEqual(len(errors), 3)
        self.assertEqual({Path(item["file"]).name for item in errors}, {"invalid.json", "malformed.json", "binary.json"})

    def test_resolves_local_model_paths_relative_to_config(self) -> None:
        relative = self.write("relative.json", {"model": "./weights/model"})
        parent = self.write("parent.json", {"model": "../weights/model.hix2pack"})
        repository = self.write("repository.json", {"model": "org/model@revision"})
        explicit_hf = self.write("explicit-hf.json", {"model": "hf://org/model@revision"})
        existing = self.directory / "existing-model"
        existing.mkdir()
        bare = self.write("bare.json", {"model": "existing-model"})

        self.assertEqual(read_model_config(relative).model, str((self.directory / "weights/model").resolve()))
        self.assertEqual(read_model_config(parent).model, str((self.directory.parent / "weights/model.hix2pack").resolve()))
        self.assertEqual(read_model_config(repository).model, "org/model@revision")
        self.assertEqual(read_model_config(explicit_hf).model, "hf://org/model@revision")
        self.assertEqual(read_model_config(bare).model, str(existing.resolve()))

    def test_resolves_relative_engine_path_flags_without_changing_other_flags(self) -> None:
        config = self.write("flags.json", {
            "model": "org/model",
            "flags": [
                "--gpus", "0,1",
                "--tokenizer", "assets/tokenizer.json",
                "--hsaco-dir=/kernels",
                "--hsaco-dir", "kernels",
                "--spill-dir=spill",
                "--cache-dir", "cache",
                "--moe-ssd-cache", "ssd",
                "--tune-cache-dir=tune",
                "--mtp-model", "draft/model.hix2pack",
                "--dflash2-model=./draft/model",
                "--solospec-adapter", "adapter",
                "--spotlight-head", "head.safetensors",
                "--steer-file=steering.gguf",
                "--offline",
            ],
        })
        actual = read_model_config(config).flags
        expected = (
            "--gpus", "0,1",
            "--tokenizer", str(self.directory / "assets/tokenizer.json"),
            "--hsaco-dir=/kernels",
            "--hsaco-dir", str(self.directory / "kernels"),
            "--spill-dir=" + str(self.directory / "spill"),
            "--cache-dir", str(self.directory / "cache"),
            "--moe-ssd-cache", str(self.directory / "ssd"),
            "--tune-cache-dir=" + str(self.directory / "tune"),
            "--mtp-model", str(self.directory / "draft/model.hix2pack"),
            "--dflash2-model=" + str(self.directory / "draft/model"),
            "--solospec-adapter", str(self.directory / "adapter"),
            "--spotlight-head", str(self.directory / "head.safetensors"),
            "--steer-file=" + str(self.directory / "steering.gguf"),
            "--offline",
        )
        self.assertEqual(actual, expected)

    def test_detects_hix2_source_root_from_standard_binary_layout(self) -> None:
        checkout = self.directory / "checkout"
        source_binary = checkout / "zig-out/bin/hix2"
        source_binary.parent.mkdir(parents=True)
        source_binary.touch()
        (checkout / "zig-out/hsaco").mkdir()

        self.assertEqual(default_engine_cwd(str(source_binary)), checkout)
        installed = self.directory / "installed/hix2"
        installed.parent.mkdir()
        installed.touch()
        (installed.parent / "zig-out").mkdir()
        self.assertEqual(default_engine_cwd(str(installed)), installed.parent)
        self.assertIsNone(default_engine_cwd("hix2"))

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
        self.working_directories = self.directory / "working-directory.txt"
        self.binary = self.directory / "hix2"
        self.binary.write_text(f"#!{sys.executable}\n{FAKE_ENGINE}", encoding="utf-8")
        self.binary.chmod(0o755)
        self.environment = mock.patch.dict(os.environ, {
            "FAKE_ENGINE_LOG": str(self.arguments),
            "FAKE_ENGINE_CWD_LOG": str(self.working_directories),
            "FAKE_ENGINE_DELAY": "0.1",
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

    def test_launch_uses_source_root_and_explicit_working_directory(self) -> None:
        checkout = self.directory / "checkout"
        source_binary = checkout / "zig-out/bin/hix2"
        source_binary.parent.mkdir(parents=True)
        source_binary.write_text(f"#!{sys.executable}\n{FAKE_ENGINE}", encoding="utf-8")
        source_binary.chmod(0o755)
        manager = self.manager(binary=str(source_binary))
        manager.load("test-model")
        self.wait_for(lambda: self.working_directories.exists())
        self.assertEqual(Path(self.working_directories.read_text(encoding="utf-8")), checkout)
        manager.unload()

        override = self.directory / "override"
        override.mkdir()
        manager = self.manager(working_directory=override)
        manager.load("test-model")
        self.wait_for(lambda: self.working_directories.read_text(encoding="utf-8") == str(override))
        self.assertEqual(Path(self.working_directories.read_text(encoding="utf-8")), override)
        manager.unload()

        manager = self.manager()
        manager.load("test-model")
        self.wait_for(lambda: self.working_directories.read_text(encoding="utf-8") == str(self.directory))
        self.assertEqual(Path(self.working_directories.read_text(encoding="utf-8")), self.directory)
        manager.unload()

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
            mock.patch.object(sys, "argv", [
                "hix2_proxy.py", "--model-config", str(config),
                "--hix2-binary", "/opt/hix2/bin/hix2",
                "--hix2-cwd", "/opt/hix2",
            ]),
            mock.patch.object(hix2_proxy, "EngineManager", return_value=manager) as constructor,
            mock.patch.object(hix2_proxy, "make_server", return_value=server),
            mock.patch.object(hix2_proxy.signal, "signal"),
        ):
            hix2_proxy.main()
        manager.load.assert_called_once_with("startup")
        self.assertEqual(constructor.call_args.kwargs["binary"], "/opt/hix2/bin/hix2")
        self.assertEqual(constructor.call_args.kwargs["working_directory"], "/opt/hix2")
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
