"""Win32 window management helper via standard user32.dll (ctypes).

Provides always-on-top pinning, bottom-right desktop docking, compact/expanded
resizing, and focusing existing windows without any third-party packages or
non-standard system calls.
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import time

user32 = ctypes.windll.user32

HWND_TOPMOST = ctypes.c_void_p(-1)
HWND_NOTOPMOST = ctypes.c_void_p(-2)

SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOACTIVATE = 0x0010
SWP_SHOWWINDOW = 0x0040

SW_RESTORE = 9
SPI_GETWORKAREA = 0x0030


class RECT(ctypes.Structure):
    _fields_ = [
        ("left", wintypes.LONG),
        ("top", wintypes.LONG),
        ("right", wintypes.LONG),
        ("bottom", wintypes.LONG),
    ]


def get_work_area() -> tuple[int, int, int, int]:
    """Return usable desktop work area (left, top, right, bottom) excluding taskbar."""
    rect = RECT()
    ok = user32.SystemParametersInfoW(SPI_GETWORKAREA, 0, ctypes.byref(rect), 0)
    if ok:
        return (rect.left, rect.top, rect.right, rect.bottom)
    return (0, 0, 1920, 1040)


def get_dpi_scale() -> float:
    """Return primary display DPI scale factor (e.g. 1.0, 1.25, 1.5, 2.0)."""
    try:
        dpi = user32.GetDpiForSystem()
        if dpi and dpi >= 96:
            return dpi / 96.0
    except Exception:
        pass
    return 1.0


def scale_px(logical_px: int) -> int:
    """Convert logical CSS pixels to physical screen pixels."""
    return int(round(logical_px * get_dpi_scale()))


def compute_dock_position(width: int, height: int, margin: int = 22) -> tuple[int, int]:
    """Compute neat bottom-right corner coordinates on the primary desktop."""
    left, top, right, bottom = get_work_area()
    x = max(left + margin, right - width - margin)
    y = max(top + margin, bottom - height - margin)
    return (x, y)


def find_window_by_title_substring(substring: str) -> int | None:
    """Find the first visible top-level window whose title contains substring."""
    matches: list[int] = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def _enum_proc(hwnd: int, _lparam: int) -> bool:
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        if substring in buf.value:
            matches.append(int(hwnd))
            return False
        return True

    user32.EnumWindows(_enum_proc, 0)
    return matches[0] if matches else None


def get_window_rect(hwnd: int) -> tuple[int, int, int, int] | None:
    rect = RECT()
    if user32.GetWindowRect(wintypes.HWND(hwnd), ctypes.byref(rect)):
        return (rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top)
    return None


def configure_window(
    title_substring: str,
    *,
    topmost: bool | None = None,
    x: int | None = None,
    y: int | None = None,
    width: int | None = None,
    height: int | None = None,
    activate: bool = False,
    wait_seconds: float = 0.0,
) -> dict[str, object]:
    """Locate a window by title substring and apply topmost/position/size."""
    deadline = time.monotonic() + max(0.0, wait_seconds)
    hwnd = find_window_by_title_substring(title_substring)
    while hwnd is None and time.monotonic() < deadline:
        time.sleep(0.08)
        hwnd = find_window_by_title_substring(title_substring)

    if hwnd is None:
        return {"found": False}

    if activate:
        if user32.IsIconic(wintypes.HWND(hwnd)):
            user32.ShowWindow(wintypes.HWND(hwnd), SW_RESTORE)
        user32.SetForegroundWindow(wintypes.HWND(hwnd))

    flags = SWP_SHOWWINDOW
    if not activate:
        flags |= SWP_NOACTIVATE

    move_x, move_y = 0, 0
    if x is None or y is None:
        flags |= SWP_NOMOVE
    else:
        move_x, move_y = int(x), int(y)

    size_w, size_h = 0, 0
    if width is None or height is None:
        flags |= SWP_NOSIZE
    else:
        size_w, size_h = int(width), int(height)

    insert_after = HWND_TOPMOST if topmost else HWND_NOTOPMOST
    if topmost is None:
        # Keep existing z-order when topmost not specified
        SWP_NOZORDER = 0x0004
        flags |= SWP_NOZORDER
        insert_after = ctypes.c_void_p(0)

    user32.SetWindowPos(
        wintypes.HWND(hwnd),
        insert_after,
        move_x,
        move_y,
        size_w,
        size_h,
        flags,
    )

    rect = get_window_rect(hwnd)
    return {
        "found": True,
        "hwnd": hwnd,
        "topmost": topmost,
        "rect": rect,
    }


def focus_window_by_title(title_substring: str) -> bool:
    """Bring an already-open window to foreground if it exists."""
    hwnd = find_window_by_title_substring(title_substring)
    if hwnd is None:
        return False
    if user32.IsIconic(wintypes.HWND(hwnd)):
        user32.ShowWindow(wintypes.HWND(hwnd), SW_RESTORE)
    user32.SetForegroundWindow(wintypes.HWND(hwnd))
    return True
