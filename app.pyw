"""TimeCheck (工数手账) desktop application launcher.

Supports two modes sharing the same localhost backend and local CSV:
- Main dashboard (default): pythonw app.pyw
- Floating desktop widget:  pythonw app.pyw --widget
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import urllib.request

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from backend.icon_gen import generate_app_icon
from backend.server import start_server

RUNTIME_FILE = BASE_DIR / "config" / ".runtime.json"
_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def check_existing_instance() -> int | None:
    """If an instance is already running on localhost, return its port."""
    if not RUNTIME_FILE.exists():
        return None
    try:
        info = json.loads(RUNTIME_FILE.read_text(encoding="utf-8"))
        port = int(info.get("port", 0))
        if port <= 0:
            return None
        with _LOCAL_OPENER.open(f"http://127.0.0.1:{port}/api/health", timeout=0.6) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if data.get("ok") and data.get("app") == "timecheck":
                return port
    except Exception:
        return None
    return None


def trigger_existing_window(port: int, widget: bool) -> None:
    """Ask the running localhost server to open or focus the requested window."""
    endpoint = "/api/widget/open" if widget else "/api/main/open"
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{endpoint}",
        data=b"{}",
        method="POST",
        headers={"Content-Type": "application/json"},
    )
    with _LOCAL_OPENER.open(req, timeout=2.5):
        pass


def main() -> None:
    parser = argparse.ArgumentParser(description="TimeCheck 工数手账")
    parser.add_argument("--widget", action="store_true", help="以桌面悬浮小插件模式启动")
    parser.add_argument("--port", type=int, default=0, help="指定本地端口 (默认自动分配)")
    parser.add_argument("--no-browser", action="store_true", help="仅启动本地服务不打开窗口")
    parser.add_argument("--no-auto-exit", action="store_true", help="关闭窗口后保持服务运行")
    args = parser.parse_args()

    # Ensure icon exists
    ico_path = BASE_DIR / "assets" / "app.ico"
    png_path = BASE_DIR / "assets" / "app.png"
    if not ico_path.exists() or not png_path.exists():
        generate_app_icon(ico_path, png_path)

    # Single-instance guard: reuse running server and open/focus requested window
    if not args.no_browser and args.port == 0:
        existing_port = check_existing_instance()
        if existing_port is not None:
            try:
                trigger_existing_window(existing_port, widget=args.widget)
                return
            except Exception:
                pass

    auto_shutdown = not (args.no_browser or args.no_auto_exit)
    srv = start_server(BASE_DIR, port=args.port, auto_shutdown=auto_shutdown)
    actual_port = srv.server_address[1]

    RUNTIME_FILE.parent.mkdir(parents=True, exist_ok=True)
    RUNTIME_FILE.write_text(
        json.dumps({"port": actual_port, "pid": os.getpid()}, ensure_ascii=False),
        encoding="utf-8",
    )

    if not args.no_browser:
        if args.widget:
            srv.open_widget_window()
        else:
            srv.open_main_window()

    try:
        srv.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
        try:
            if RUNTIME_FILE.exists():
                info = json.loads(RUNTIME_FILE.read_text(encoding="utf-8"))
                if info.get("pid") == os.getpid():
                    RUNTIME_FILE.unlink()
        except Exception:
            pass


if __name__ == "__main__":
    main()
