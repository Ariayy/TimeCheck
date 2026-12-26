"""Localhost-only HTTP API server for TimeCheck (工数手账).

Binds strictly to 127.0.0.1 — never exposes any network interface, never triggers
Windows Firewall prompts, supports real-time SSE sync between main dashboard and
floating desktop widget, and cleanly auto-exits when all app windows close.
"""

from __future__ import annotations

from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import queue
import subprocess
import threading
import time
from typing import Any
from urllib.parse import urlparse
import webbrowser

from .startup import StartupManager
from .storage import WorklogStorage
from .win_helper import (
    compute_dock_position,
    configure_window,
    focus_window_by_title,
    scale_px,
)

MAIN_WINDOW_TITLE = "工数手账 · TimeCheck"
WIDGET_WINDOW_TITLE = "工数速记 · 桌面小插件"

# Logical DIP sizes (scaled automatically for Windows 100%/125%/150% DPI)
WIDGET_LOGICAL_WIDTH = 440
WIDGET_LOGICAL_HEIGHT_EXPANDED = 436
WIDGET_LOGICAL_HEIGHT_COMPACT = 210


def widget_physical_size(compact: bool) -> tuple[int, int]:
    w = scale_px(WIDGET_LOGICAL_WIDTH)
    h = scale_px(WIDGET_LOGICAL_HEIGHT_COMPACT if compact else WIDGET_LOGICAL_HEIGHT_EXPANDED)
    return (w, h)


def find_edge_or_chrome() -> Path | None:
    """Find installed Chromium browser (Microsoft Edge preferred on Windows)."""
    candidates = [
        Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        Path(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
    ]
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        candidates.extend(
            [
                Path(local_app) / r"Microsoft\Edge\Application\msedge.exe",
                Path(local_app) / r"Google\Chrome\Application\chrome.exe",
            ]
        )
    for c in candidates:
        if c.exists():
            return c
    return None


def launch_browser_app(
    url: str,
    *,
    width: int = 1180,
    height: int = 780,
    pos: tuple[int, int] | None = None,
) -> None:
    """Open URL in a clean frameless-style Edge/Chrome desktop app window."""
    browser = find_edge_or_chrome()
    if browser is not None:
        args = [
            str(browser),
            f"--app={url}",
            f"--window-size={width},{height}",
            "--no-first-run",
            "--no-default-browser-check",
        ]
        if pos is not None:
            args.append(f"--window-position={pos[0]},{pos[1]}")
        subprocess.Popen(args, close_fds=True)
    else:
        webbrowser.open(url)


class TimeCheckServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        base_dir: Path,
        auto_shutdown: bool = True,
    ) -> None:
        self.base_dir = Path(base_dir)
        self.web_dir = self.base_dir / "web"
        self.storage = WorklogStorage(self.base_dir)
        self.startup = StartupManager(self.base_dir)
        self.auto_shutdown = auto_shutdown

        self._client_lock = threading.Lock()
        self._active_clients = 0
        self._ever_connected = False
        self._last_disconnect_at = time.monotonic()
        self._started_at = time.monotonic()
        self._shutdown_event = threading.Event()
        self._subscribers: set[queue.Queue[str]] = set()

        super().__init__(server_address, TimeCheckRequestHandler)

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.server_address[1]}"

    def subscribe(self) -> queue.Queue[str]:
        q: queue.Queue[str] = queue.Queue(maxsize=32)
        with self._client_lock:
            self._subscribers.add(q)
            self._active_clients += 1
            self._ever_connected = True
        return q

    def unsubscribe(self, q: queue.Queue[str]) -> None:
        with self._client_lock:
            self._subscribers.discard(q)
            self._active_clients = max(0, self._active_clients - 1)
            if self._active_clients == 0:
                self._last_disconnect_at = time.monotonic()

    def broadcast_change(self, reason: str = "update") -> None:
        payload = json.dumps({"reason": reason, "ts": time.time()}, ensure_ascii=False)
        msg = f"event: changed\ndata: {payload}\n\n"
        with self._client_lock:
            subs = list(self._subscribers)
        for q in subs:
            try:
                q.put_nowait(msg)
            except queue.Full:
                pass

    def open_main_window(self) -> dict[str, Any]:
        if focus_window_by_title(MAIN_WINDOW_TITLE):
            return {"ok": True, "reused": True}
        launch_browser_app(f"{self.base_url}/", width=1180, height=780)
        return {"ok": True, "reused": False}

    def open_widget_window(self) -> dict[str, Any]:
        settings = self.storage.get_settings()
        pinned = bool(settings.get("widget_pinned", True))
        compact = bool(settings.get("widget_compact", False))
        phys_w, phys_h = widget_physical_size(compact)

        if focus_window_by_title(WIDGET_WINDOW_TITLE):
            configure_window(WIDGET_WINDOW_TITLE, topmost=pinned, activate=True)
            return {"ok": True, "reused": True}

        pos = compute_dock_position(phys_w, phys_h, margin=scale_px(20))
        launch_browser_app(
            f"{self.base_url}/widget",
            width=WIDGET_LOGICAL_WIDTH,
            height=WIDGET_LOGICAL_HEIGHT_COMPACT if compact else WIDGET_LOGICAL_HEIGHT_EXPANDED,
            pos=pos,
        )

        # Apply Win32 topmost + exact dock position asynchronously as soon as window appears
        def _pin_when_ready() -> None:
            configure_window(
                WIDGET_WINDOW_TITLE,
                topmost=pinned,
                x=pos[0],
                y=pos[1],
                width=phys_w,
                height=phys_h,
                activate=True,
                wait_seconds=6.0,
            )

        threading.Thread(target=_pin_when_ready, daemon=True).start()
        return {"ok": True, "reused": False}

    def should_idle_exit(self) -> bool:
        if not self.auto_shutdown:
            return False
        now = time.monotonic()
        with self._client_lock:
            if self._active_clients > 0:
                return False
            if self._ever_connected:
                # 4s grace period allows F5 refresh or switching main <-> widget
                return (now - self._last_disconnect_at) > 4.0
            # If browser never connected after 35s, clean up
            return (now - self._started_at) > 35.0

    def request_shutdown(self) -> None:
        self._shutdown_event.set()
        with self._client_lock:
            for q in list(self._subscribers):
                try:
                    q.put_nowait("")
                except queue.Full:
                    pass
        threading.Thread(target=self.shutdown, daemon=True).start()


class TimeCheckRequestHandler(BaseHTTPRequestHandler):
    server: TimeCheckServer

    def log_message(self, format: str, *args: Any) -> None:
        # Silent by default (pythonw has no console)
        return

    def _send_json(self, payload: Any, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            self._send_json({"ok": True, "app": "timecheck"})
            return

        if path == "/api/events":
            self._handle_sse()
            return

        if path == "/api/state":
            data = self.server.storage.list_entries()
            self._send_json(
                {
                    "entries": data["entries"],
                    "version": data["version"],
                    "csv_path": data["csv_path"],
                    "data_dir": str(self.server.storage.data_dir),
                    "settings": self.server.storage.get_settings(),
                    "startup": self.server.startup.status(),
                    "backups": self.server.storage.list_backups(),
                }
            )
            return

        if path == "/api/entries":
            self._send_json(self.server.storage.list_entries())
            return

        if path == "/api/export/csv":
            csv_bytes = self.server.storage.csv_path.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/csv; charset=utf-8")
            self.send_header(
                "Content-Disposition", 'attachment; filename="worklogs.csv"'
            )
            self.send_header("Content-Length", str(len(csv_bytes)))
            self.end_headers()
            self.wfile.write(csv_bytes)
            return

        if path in ("/widget", "/widget/"):
            self._serve_static("/widget.html")
            return

        self._serve_static(path)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        try:
            body = self._read_json_body()
        except Exception:
            self._send_json({"error": "请求数据格式不正确"}, HTTPStatus.BAD_REQUEST)
            return

        try:
            if path == "/api/entries":
                result = self.server.storage.add_entry(
                    body.get("date"), body.get("hours"), body.get("content")
                )
                self.server.broadcast_change("entry_added")
                self._send_json(result, HTTPStatus.CREATED)
                return

            if path == "/api/startup":
                enabled = bool(body.get("enabled", False))
                settings = self.server.storage.get_settings()
                mode = body.get("mode") or settings.get("startup_mode", "main")
                if mode in ("main", "widget"):
                    settings = self.server.storage.update_settings({"startup_mode": mode})
                status = self.server.startup.set_enabled(enabled, mode=settings["startup_mode"])
                self.server.broadcast_change("startup")
                self._send_json({"startup": status, "settings": settings})
                return

            if path == "/api/settings":
                settings = self.server.storage.update_settings(body)
                # If startup_mode changed while startup is already enabled, refresh the .lnk
                if "startup_mode" in body and self.server.startup.is_enabled():
                    self.server.startup.set_enabled(True, mode=settings["startup_mode"])
                self.server.broadcast_change("settings")
                self._send_json({"settings": settings})
                return

            if path == "/api/widget/open":
                res = self.server.open_widget_window()
                self._send_json(res)
                return

            if path == "/api/main/open":
                res = self.server.open_main_window()
                self._send_json(res)
                return

            if path == "/api/widget/window":
                patch: dict[str, Any] = {}
                topmost = body.get("topmost")
                compact = body.get("compact")
                dock = bool(body.get("dock", False))

                if topmost is not None:
                    patch["widget_pinned"] = bool(topmost)
                if compact is not None:
                    patch["widget_compact"] = bool(compact)

                settings = (
                    self.server.storage.update_settings(patch)
                    if patch
                    else self.server.storage.get_settings()
                )
                effective_pinned = bool(settings.get("widget_pinned", True))
                effective_compact = bool(settings.get("widget_compact", False))
                phys_w, phys_h = widget_physical_size(effective_compact)

                width = phys_w if (compact is not None or dock) else None
                height = phys_h if (compact is not None or dock) else None
                pos = (
                    compute_dock_position(phys_w, phys_h, margin=scale_px(20))
                    if dock
                    else (None, None)
                )

                win_res = configure_window(
                    WIDGET_WINDOW_TITLE,
                    topmost=effective_pinned,
                    x=pos[0],
                    y=pos[1],
                    width=width,
                    height=height,
                    activate=False,
                )
                if patch:
                    self.server.broadcast_change("settings")
                self._send_json({"ok": True, "window": win_res, "settings": settings})
                return

            if path == "/api/backup":
                res = self.server.storage.create_manual_backup()
                self._send_json(res)
                return

            if path == "/api/open-data-dir":
                os.startfile(str(self.server.storage.data_dir))
                self._send_json({"ok": True})
                return

            if path == "/api/open-csv":
                os.startfile(str(self.server.storage.csv_path))
                self._send_json({"ok": True})
                return

            if path == "/api/open-startup-dir":
                startup_dir = self.server.startup.startup_dir
                startup_dir.mkdir(parents=True, exist_ok=True)
                os.startfile(str(startup_dir))
                self._send_json({"ok": True})
                return

            if path == "/api/ping":
                self._send_json({"ok": True})
                return

            self._send_json({"error": "未知接口"}, HTTPStatus.NOT_FOUND)
        except (ValueError, IndexError) as exc:
            self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self._send_json({"error": f"操作失败: {exc}"}, HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_PUT(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        if not path.startswith("/api/entries/"):
            self._send_json({"error": "未知接口"}, HTTPStatus.NOT_FOUND)
            return
        try:
            entry_id = int(path.rsplit("/", 1)[-1])
            body = self._read_json_body()
            result = self.server.storage.update_entry(
                entry_id, body.get("date"), body.get("hours"), body.get("content")
            )
            self.server.broadcast_change("entry_updated")
            self._send_json(result)
        except (ValueError, IndexError) as exc:
            self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self._send_json({"error": f"更新失败: {exc}"}, HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        if not path.startswith("/api/entries/"):
            self._send_json({"error": "未知接口"}, HTTPStatus.NOT_FOUND)
            return
        try:
            entry_id = int(path.rsplit("/", 1)[-1])
            result = self.server.storage.delete_entry(entry_id)
            self.server.broadcast_change("entry_deleted")
            self._send_json(result)
        except (ValueError, IndexError) as exc:
            self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self._send_json({"error": f"删除失败: {exc}"}, HTTPStatus.INTERNAL_SERVER_ERROR)

    def _handle_sse(self) -> None:
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.end_headers()

        q = self.server.subscribe()
        try:
            self.wfile.write(b"event: ready\ndata: ok\n\n")
            self.wfile.flush()
            while not self.server._shutdown_event.is_set():
                try:
                    msg = q.get(timeout=2.0)
                    if msg:
                        self.wfile.write(msg.encode("utf-8"))
                        self.wfile.flush()
                except queue.Empty:
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            self.server.unsubscribe(q)

    def _serve_static(self, url_path: str) -> None:
        rel = "index.html" if url_path in ("", "/") else url_path.lstrip("/")
        if rel == "favicon.ico":
            target = (self.server.base_dir / "assets" / "app.ico").resolve()
            allowed_root = (self.server.base_dir / "assets").resolve()
        elif rel == "favicon.png":
            target = (self.server.base_dir / "assets" / "app.png").resolve()
            allowed_root = (self.server.base_dir / "assets").resolve()
        else:
            target = (self.server.web_dir / rel).resolve()
            allowed_root = self.server.web_dir.resolve()

        try:
            target.relative_to(allowed_root)
        except ValueError:
            self.send_error(HTTPStatus.FORBIDDEN)
            return

        if not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return

        ctype, _ = mimetypes.guess_type(str(target))
        if target.suffix == ".ico":
            ctype = "image/x-icon"
        elif target.suffix == ".js":
            ctype = "application/javascript; charset=utf-8"
        elif target.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif target.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        elif not ctype:
            ctype = "application/octet-stream"

        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)


def start_server(base_dir: Path, port: int = 0, auto_shutdown: bool = True) -> TimeCheckServer:
    """Create and bind the local HTTP server strictly on 127.0.0.1."""
    srv = TimeCheckServer(("127.0.0.1", port), base_dir=base_dir, auto_shutdown=auto_shutdown)
    if auto_shutdown:
        def _watchdog() -> None:
            while not srv._shutdown_event.is_set():
                time.sleep(1.0)
                if srv.should_idle_exit():
                    srv.request_shutdown()
                    break

        threading.Thread(target=_watchdog, daemon=True).start()
    return srv
