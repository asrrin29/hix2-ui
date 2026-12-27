"""Model configuration discovery and child-process lifecycle for hix2-ui."""
from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from typing import Any, BinaryIO, Callable
from urllib import error, parse, request


class EngineError(Exception):
    """An engine configuration or lifecycle operation failed."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class ModelConfig:
    id: str
    name: str
    model: str
    flags: tuple[str, ...]
    path: Path


@dataclass
class ProcessHandle:
    process: subprocess.Popen
    log: BinaryIO
    config: ModelConfig
    stopping: bool = False
    ready: bool = False


def resolve_model_spec(model: str, config_path: Path) -> str:
    """Resolve local model paths against the JSON file and preserve repository IDs."""
    if model.startswith("hf://"):
        return model
    expanded = Path(model).expanduser()
    if expanded.is_absolute():
        return str(expanded.resolve())
    if model.startswith(("./", "../")) or model.endswith(".hix2pack"):
        return str((config_path.parent / expanded).resolve())
    candidate = config_path.parent / expanded
    if candidate.exists():
        return str(candidate.resolve())
    return model


def resolve_path(value: str, config_path: Path) -> str:
    """Resolve a filesystem path relative to the model JSON file."""
    expanded = Path(value).expanduser()
    if expanded.is_absolute():
        return str(expanded.resolve())
    return str((config_path.parent / expanded).resolve())


PATH_VALUE_OPTIONS = frozenset({
    "--cache-dir",
    "--hsaco-dir",
    "--tokenizer",
    "--spill-dir",
    "--moe-ssd-cache",
    "--tune-cache-dir",
    "--solospec-adapter",
    "--spotlight-head",
    "--steer-file",
})

MODEL_VALUE_OPTIONS = frozenset({"--mtp-model", "--dflash2-model"})


def resolve_engine_flags(flags: tuple[str, ...], config_path: Path) -> tuple[str, ...]:
    """Anchor hix2 serve path options to the model JSON directory."""
    resolved: list[str] = []
    index = 0
    while index < len(flags):
        flag = flags[index]
        name, separator, value = flag.partition("=")
        if name not in PATH_VALUE_OPTIONS | MODEL_VALUE_OPTIONS:
            resolved.append(flag)
            index += 1
            continue
        resolver = resolve_model_spec if name in MODEL_VALUE_OPTIONS else resolve_path
        if separator:
            if value:
                resolved.append(f"{name}={resolver(value, config_path)}")
            else:
                resolved.append(flag)
            index += 1
            continue
        if index + 1 >= len(flags) or flags[index + 1].startswith("-"):
            resolved.append(flag)
            index += 1
            continue
        resolved.extend((flag, resolver(flags[index + 1], config_path)))
        index += 2
    return tuple(resolved)


def default_engine_cwd(binary: str) -> Path | None:
    """Return the source root for hix2's standard zig-out/bin layout."""
    if os.path.sep not in binary and (os.path.altsep is None or os.path.altsep not in binary):
        return None
    executable = Path(binary).expanduser().resolve()
    if executable.parent.name == "bin" and executable.parent.parent.name == "zig-out":
        return executable.parent.parent.parent
    if (executable.parent / "zig-out").is_dir():
        return executable.parent
    return None


def read_model_config(path: str | Path, config_id: str | None = None) -> ModelConfig:
    """Read one JSON config without invoking a shell or exposing its flags."""
    config_path = Path(path).expanduser().resolve()
    try:
        with config_path.open(encoding="utf-8") as stream:
            data = json.load(stream)
    except FileNotFoundError as exc:
        raise ValueError(f"Model configuration not found: {config_path}") from exc
    except (OSError, json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ValueError(f"Cannot read model configuration {config_path}: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError(f"{config_path.name} must contain a JSON object.")

    model = data.get("model")
    name = data.get("name", config_path.stem)
    flags = data.get("flags", [])
    if not isinstance(model, str) or not model.strip() or model.strip().startswith("-"):
        raise ValueError(f"{config_path.name} requires a non-empty string 'model' that is not a flag.")
    if not isinstance(name, str) or not name.strip():
        raise ValueError(f"{config_path.name} requires a non-empty string 'name'.")
    if not isinstance(flags, list) or any(not isinstance(item, str) or not item for item in flags):
        raise ValueError(f"{config_path.name} requires 'flags' to be an array of non-empty strings.")
    if any("\x00" in value for value in (model, name, *flags)):
        raise ValueError(f"{config_path.name} cannot contain a null character.")
    for flag in flags:
        if flag == "--":
            raise ValueError(f"{config_path.name} cannot use '--' because the UI must append its address flags.")
        if flag.split("=", 1)[0] in {"--model", "--host", "--port"}:
            raise ValueError(f"{config_path.name} cannot override 'model', '--host', or '--port'.")
    return ModelConfig(
        config_id or config_path.stem,
        name.strip(),
        resolve_model_spec(model.strip(), config_path),
        resolve_engine_flags(tuple(flags), config_path),
        config_path,
    )


def discover_model_configs(
    directory: str | Path | None,
    extra_paths: tuple[str | Path, ...] = (),
) -> tuple[dict[str, ModelConfig], list[dict[str, str]]]:
    """Discover explicit configs and, optionally, JSON files in one directory."""
    paths = [Path(item).expanduser().resolve() for item in extra_paths]
    errors: list[dict[str, str]] = []
    if directory is not None:
        model_directory = Path(directory).expanduser().resolve()
        if model_directory.is_dir():
            paths.extend(sorted(model_directory.glob("*.json"), key=lambda item: item.name))
        else:
            errors.append({"file": str(model_directory), "error": "Model directory is not available."})

    configs: dict[str, ModelConfig] = {}
    seen: set[Path] = set()
    for path in paths:
        path = path.resolve()
        if path in seen:
            continue
        seen.add(path)
        try:
            config = read_model_config(path)
        except ValueError as exc:
            errors.append({"file": str(path), "error": str(exc)})
            continue
        if config.id in configs:
            errors.append({"file": str(path), "error": f"Duplicate model id '{config.id}'."})
            continue
        configs[config.id] = config
    return configs, errors


def probe_models(base_url: str, api_key: str = "", timeout: float = 1.0) -> int | None:
    """Return an HTTP status, or None when no HTTP response was received."""
    headers = {"Accept": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    req = request.Request(f"{base_url.rstrip('/')}/models", headers=headers)
    try:
        with request.urlopen(req, timeout=timeout) as response:
            response.read()
            return response.status
    except error.HTTPError as exc:
        status = exc.code
        exc.close()
        return status
    except (error.URLError, TimeoutError, OSError):
        return None


Probe = Callable[[str, str, float], int | None]


class EngineManager:
    """Own at most one engine child process and serialize lifecycle operations."""

    def __init__(
        self,
        base_url: str,
        api_key: str = "",
        binary: str = "hix2",
        working_directory: str | Path | None = None,
        model_directory: str | Path | None = None,
        extra_config_paths: tuple[str | Path, ...] = (),
        startup_timeout: float = 300.0,
        stop_timeout: float = 10.0,
        poll_interval: float = 1.0,
        probe: Probe | None = None,
    ) -> None:
        if startup_timeout <= 0 or stop_timeout <= 0 or poll_interval <= 0:
            raise ValueError("Timeouts and the poll interval must be greater than zero.")
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.binary = binary.strip() or "hix2"
        if os.path.sep in self.binary or (os.path.altsep and os.path.altsep in self.binary):
            self.binary = str(Path(self.binary).expanduser().resolve())
        else:
            self.binary = shutil.which(self.binary) or self.binary
        self.working_directory = (
            Path(working_directory).expanduser().resolve() if working_directory is not None else None
        )
        self.model_directory = (
            Path(model_directory).expanduser().resolve() if model_directory is not None else None
        )
        self.extra_config_paths = tuple(Path(item).expanduser().resolve() for item in extra_config_paths)
        self.startup_timeout = startup_timeout
        self.stop_timeout = stop_timeout
        self.poll_interval = poll_interval
        self._probe = probe or probe_models
        self._operation_lock = threading.Lock()
        self._terminate_lock = threading.Lock()
        self._state_lock = threading.RLock()
        self._handle: ProcessHandle | None = None
        self._config_id: str | None = None
        self._status = "stopped"
        self._error = ""
        self._configs: dict[str, ModelConfig] = {}
        self._errors: list[dict[str, str]] = []
        self.refresh_models()

    def refresh_models(self) -> None:
        configs, errors = discover_model_configs(self.model_directory, self.extra_config_paths)
        with self._state_lock:
            self._configs = configs
            self._errors = errors

    def payload(self) -> dict[str, Any]:
        """Return public state without exposing model flags or credentials."""
        with self._state_lock:
            handle = self._handle
            active = handle.config.id if handle else self._config_id
            config = handle.config if handle else self._configs.get(active or "")
            process = handle.process if handle else None
            return {
                "managed": True,
                "status": self._status,
                "active": active if self._status != "stopped" else None,
                "model": config.name if config else active,
                "pid": process.pid if process is not None and process.poll() is None else None,
                "error": self._error,
                "models": [{"id": item.id, "name": item.name} for item in self._configs.values()],
                "errors": list(self._errors),
            }

    def configure(self, base_url: str, api_key: str = "") -> None:
        """Change the upstream only when no managed child is running."""
        with self._operation_lock:
            with self._state_lock:
                handle = self._handle
            if handle and handle.process.poll() is None:
                raise EngineError("Unload the managed engine before changing the hix2 address.", 409)
            if handle:
                self._stop_process(handle)
                if handle.process.poll() is None:
                    raise EngineError("The managed engine could not be stopped.", 500)
            self.base_url = base_url.rstrip("/")
            self.api_key = api_key

    def _engine_address(self) -> tuple[str, int]:
        parsed = parse.urlsplit(self.base_url)
        if (
            parsed.scheme != "http"
            or parsed.hostname not in {"127.0.0.1", "localhost"}
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
        ):
            raise EngineError("Managed hix2 requires a local HTTP --hix2-url without credentials.")
        if parsed.path.rstrip("/") != "/v1":
            raise EngineError("Managed hix2 requires an --hix2-url ending in /v1.")
        try:
            port = parsed.port if parsed.port is not None else 80
        except ValueError as exc:
            raise EngineError("The hix2 address has an invalid port.") from exc
        if not 1 <= port <= 65535:
            raise EngineError("The hix2 address has an invalid port.")
        host = "127.0.0.1" if parsed.hostname == "localhost" else parsed.hostname
        return host, port

    def _ensure_port_available(self) -> None:
        try:
            status = self._probe(self.base_url, self.api_key, 0.5)
        except Exception:
            status = None
        if status is not None:
            raise EngineError(f"An API is already responding at {self.base_url}.", 409)

    def load(self, model_id: str) -> dict[str, Any]:
        """Start a discovered model, replacing any managed engine already running."""
        if not isinstance(model_id, str) or not model_id:
            raise EngineError("A model configuration id is required.")
        with self._operation_lock:
            self.refresh_models()
            with self._state_lock:
                config = self._configs.get(model_id)
                if config is None:
                    raise EngineError(f"Unknown model configuration: {model_id}", 404)
                handle = self._handle
                if (
                    handle
                    and handle.process.poll() is None
                    and handle.config.id == model_id
                    and self._status in {"starting", "running"}
                ):
                    return self.payload()
            if handle:
                self._stop_process(handle)
                if handle.process.poll() is None:
                    raise EngineError("The managed engine could not be stopped; no new process was started.", 500)
            self._engine_address()
            self._ensure_port_available()
            return self._start(config)

    def _start(self, config: ModelConfig) -> dict[str, Any]:
        host, port = self._engine_address()
        command = [self.binary, "serve", config.model, *config.flags, "--host", host, "--port", str(port)]
        cwd = self.working_directory or default_engine_cwd(self.binary) or config.path.parent
        log = tempfile.TemporaryFile(prefix="hix2-ui-engine-")
        with self._state_lock:
            self._status = "starting"
            self._config_id = config.id
            self._error = ""
        try:
            process = subprocess.Popen(
                command,
                cwd=str(cwd) if cwd is not None else None,
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
        except (OSError, ValueError) as exc:
            log.close()
            message = f"Cannot start hix2 binary '{self.binary}': {exc}"
            with self._state_lock:
                self._handle = None
                self._status = "error"
                self._error = message
            raise EngineError(message, 500) from exc
        handle = ProcessHandle(process, log, config)
        with self._state_lock:
            self._handle = handle
        threading.Thread(target=self._watch_process, args=(handle,), daemon=True).start()
        return self.payload()

    def _watch_process(self, handle: ProcessHandle) -> None:
        process = handle.process
        deadline = time.monotonic() + self.startup_timeout
        while not handle.ready:
            if process.poll() is not None:
                self._fail_process(handle, f"hix2 exited with status {process.returncode}.{self._log_tail(handle)}")
                return
            if time.monotonic() >= deadline:
                message = f"hix2 did not become ready within {self.startup_timeout:g} seconds.{self._log_tail(handle)}"
                self._stop_process(handle, message)
                return
            try:
                status = self._probe(self.base_url, self.api_key, 1.0)
            except Exception:
                status = None
            if status == 200:
                with self._state_lock:
                    if self._handle is handle and not handle.stopping:
                        handle.ready = True
                        self._status = "running"
                        self._error = ""
                if handle.stopping or self._handle is not handle:
                    return
                break
            time.sleep(self.poll_interval)
        returncode = process.wait()
        if not handle.stopping:
            self._fail_process(handle, f"hix2 exited with status {returncode}.{self._log_tail(handle)}")

    def _log_tail(self, handle: ProcessHandle) -> str:
        try:
            handle.log.flush()
            handle.log.seek(0)
            output = handle.log.read()[-4000:].decode("utf-8", errors="replace").strip()
            handle.log.seek(0, os.SEEK_END)
        except (OSError, ValueError):
            return ""
        return f" Last output: {output}" if output else ""

    def _fail_process(self, handle: ProcessHandle, message: str) -> None:
        with self._state_lock:
            if self._handle is not handle or handle.stopping:
                return
            self._handle = None
            self._config_id = handle.config.id
            self._status = "error"
            self._error = message
        handle.log.close()

    def _signal_process(self, process: subprocess.Popen, sig: int) -> None:
        if os.name == "posix":
            try:
                os.killpg(process.pid, sig)
                return
            except OSError:
                pass
        try:
            process.send_signal(sig)
        except OSError:
            pass

    def _terminate_process(self, process: subprocess.Popen) -> str:
        if process.poll() is not None:
            return ""
        self._signal_process(process, signal.SIGTERM)
        try:
            process.wait(timeout=self.stop_timeout)
            return ""
        except subprocess.TimeoutExpired:
            self._signal_process(process, signal.SIGKILL)
            try:
                process.wait(timeout=5)
                return ""
            except subprocess.TimeoutExpired:
                return "hix2 did not stop after SIGKILL."

    def _stop_process(self, handle: ProcessHandle, error_message: str = "") -> None:
        with self._terminate_lock:
            with self._state_lock:
                if self._handle is not handle:
                    return
                handle.stopping = True
                self._status = "stopping"
                self._error = error_message
            stop_error = self._terminate_process(handle.process)
            message = error_message or stop_error
            with self._state_lock:
                still_running = handle.process.poll() is None
                if still_running:
                    self._handle = handle
                    self._config_id = handle.config.id
                    self._status = "error"
                    self._error = message or "hix2 is still running."
                else:
                    self._handle = None
                    if message:
                        self._config_id = handle.config.id
                        self._status = "error"
                        self._error = message
                    else:
                        self._config_id = None
                        self._status = "stopped"
                        self._error = ""
            if handle.process.poll() is not None:
                handle.log.close()

    def unload(self) -> dict[str, Any]:
        """Stop only the child owned by this manager; never stop an external server."""
        with self._operation_lock:
            with self._state_lock:
                handle = self._handle
                if handle is None:
                    self._config_id = None
                    self._status = "stopped"
                    self._error = ""
            if handle:
                self._stop_process(handle)
            return self.payload()

    def close(self) -> None:
        self.unload()
