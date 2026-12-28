"""Generate app icons and clean double-click Windows launcher shortcuts (.lnk)."""

from __future__ import annotations

import argparse
from pathlib import Path
import sys

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from backend.icon_gen import generate_app_icon
from backend.startup import StartupManager
from backend.storage import WorklogStorage


def main() -> None:
    parser = argparse.ArgumentParser(description="初始化工数手账图标与快捷方式")
    parser.add_argument("--desktop", action="store_true", help="同时在桌面创建主界面与小插件快捷方式")
    args = parser.parse_args()

    ico_path = BASE_DIR / "assets" / "app.ico"
    png_path = BASE_DIR / "assets" / "app.png"
    generate_app_icon(ico_path, png_path)
    print(f"[OK] Icon generated: {ico_path}")

    # Initialize current month data/worklogs_YYYY-MM.csv with UTF-8 BOM header
    storage = WorklogStorage(BASE_DIR)
    print(f"[OK] Monthly data file ready: {storage.month_csv_path(storage.current_month())}")

    mgr = StartupManager(BASE_DIR)
    main_lnk = BASE_DIR / "工数手账.lnk"
    mgr.create_launcher_shortcut(main_lnk, mode="main")
    print(f"[OK] Main launcher shortcut created: {main_lnk}")

    widget_lnk = BASE_DIR / "工数小插件.lnk"
    mgr.create_launcher_shortcut(widget_lnk, mode="widget")
    print(f"[OK] Widget launcher shortcut created: {widget_lnk}")

    if args.desktop:
        desktop_main = Path.home() / "Desktop" / "工数手账.lnk"
        desktop_widget = Path.home() / "Desktop" / "工数小插件.lnk"
        mgr.create_launcher_shortcut(desktop_main, mode="main")
        mgr.create_launcher_shortcut(desktop_widget, mode="widget")
        print(f"[OK] Desktop shortcuts created: {desktop_main}, {desktop_widget}")


if __name__ == "__main__":
    main()
