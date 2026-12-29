"""Win32 window & taskbar identity helper via standard user32.dll / shell32.dll.

Provides:
- Independent Windows taskbar button & custom app icon via SHGetPropertyStoreForWindow
  (AppUserModelID + RelaunchIconResource + WM_SETICON) so Edge --app windows do not
  merge into the Microsoft Edge taskbar group.
- Always-on-top pinning, DPI-aware bottom-right desktop docking, compact/expanded
  resizing, and focusing existing windows.
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import subprocess
import time

user32 = ctypes.windll.user32
shell32 = ctypes.windll.shell32

HWND_TOPMOST = ctypes.c_void_p(-1)
HWND_NOTOPMOST = ctypes.c_void_p(-2)

SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010
SWP_SHOWWINDOW = 0x0040

SW_RESTORE = 9
SPI_GETWORKAREA = 0x0030

IMAGE_ICON = 1
LR_LOADFROMFILE = 0x0010
LR_DEFAULTSIZE = 0x0040
WM_SETICON = 0x0080
ICON_SMALL = 0
ICON_BIG = 1
VT_LPWSTR = 31

# Keep HICON handles alive for the lifetime of the process so taskbar icons stay valid.
_ICON_CACHE: dict[tuple[str, int], int] = {}


class RECT(ctypes.Structure):
    _fields_ = [
        ("left", wintypes.LONG),
        ("top", wintypes.LONG),
        ("right", wintypes.LONG),
        ("bottom", wintypes.LONG),
    ]


class GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", wintypes.DWORD),
        ("Data2", wintypes.WORD),
        ("Data3", wintypes.WORD),
        ("Data4", ctypes.c_ubyte * 8),
    ]

    @classmethod
    def from_str(cls, text: str) -> "GUID":
        clean = text.strip("{}").replace("-", "")
        d1 = int(clean[0:8], 16)
        d2 = int(clean[8:12], 16)
        d3 = int(clean[12:16], 16)
        d4 = (ctypes.c_ubyte * 8)(*[int(clean[i : i + 2], 16) for i in range(16, 32, 2)])
        return cls(d1, d2, d3, d4)


class PROPERTYKEY(ctypes.Structure):
    _fields_ = [
        ("fmtid", GUID),
        ("pid", wintypes.DWORD),
    ]


class PROPVARIANT(ctypes.Structure):
    _fields_ = [
        ("vt", wintypes.WORD),
        ("wReserved1", wintypes.WORD),
        ("wReserved2", wintypes.WORD),
        ("wReserved3", wintypes.WORD),
        ("pwszVal", wintypes.LPWSTR),
        ("padding", ctypes.c_void_p),
    ]


IID_IPropertyStore = GUID.from_str("{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}")
_PKEY_AUMID_FMTID = GUID.from_str("{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}")
PKEY_AppUserModel_RelaunchCommand = PROPERTYKEY(_PKEY_AUMID_FMTID, 2)
PKEY_AppUserModel_RelaunchIconResource = PROPERTYKEY(_PKEY_AUMID_FMTID, 3)
PKEY_AppUserModel_RelaunchDisplayNameResource = PROPERTYKEY(_PKEY_AUMID_FMTID, 4)
PKEY_AppUserModel_ID = PROPERTYKEY(_PKEY_AUMID_FMTID, 5)

# Declare explicit ctypes prototypes for 64-bit safety
user32.LoadImageW.argtypes = [
    wintypes.HINSTANCE,
    wintypes.LPCWSTR,
    wintypes.UINT,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.UINT,
]
user32.LoadImageW.restype = wintypes.HANDLE

user32.SendMessageW.argtypes = [
    wintypes.HWND,
    wintypes.UINT,
    wintypes.WPARAM,
    wintypes.LPARAM,
]
user32.SendMessageW.restype = ctypes.c_ssize_t

shell32.SHGetPropertyStoreForWindow.argtypes = [
    wintypes.HWND,
    ctypes.POINTER(GUID),
    ctypes.POINTER(ctypes.c_void_p),
]
shell32.SHGetPropertyStoreForWindow.restype = ctypes.HRESULT


def _com_vtable_call(ptr: ctypes.c_void_p, slot: int, restype, argtypes, *args):
    vtable = ctypes.cast(ptr, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p)))[0]
    fn_type = ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)
    fn = fn_type(vtable[slot])
    return fn(ptr, *args)


def _load_icon_handle(icon_path: Path, size: int) -> int:
    key = (str(icon_path.resolve()), size)
    cached = _ICON_CACHE.get(key)
    if cached:
        return cached
    hicon = user32.LoadImageW(
        None,
        str(icon_path),
        IMAGE_ICON,
        size,
        size,
        LR_LOADFROMFILE,
    )
    if hicon:
        _ICON_CACHE[key] = int(hicon)
        return int(hicon)
    return 0


def apply_taskbar_identity(
    hwnd: int,
    *,
    app_id: str,
    display_name: str,
    icon_path: Path | None = None,
    relaunch_command: str | None = None,
) -> bool:
    """Assign an explicit AppUserModelID and custom icon so the window has its own taskbar button."""
    ok = False
    store = ctypes.c_void_p()
    try:
        hr = shell32.SHGetPropertyStoreForWindow(
            wintypes.HWND(hwnd),
            ctypes.byref(IID_IPropertyStore),
            ctypes.byref(store),
        )
        if hr >= 0 and store.value:
            def _set_str(pkey: PROPERTYKEY, value: str) -> None:
                pv = PROPVARIANT()
                pv.vt = VT_LPWSTR
                pv.pwszVal = value
                _com_vtable_call(
                    store,
                    6,  # IPropertyStore::SetValue
                    ctypes.HRESULT,
                    [ctypes.POINTER(PROPERTYKEY), ctypes.POINTER(PROPVARIANT)],
                    ctypes.byref(pkey),
                    ctypes.byref(pv),
                )

            _set_str(PKEY_AppUserModel_ID, app_id)
            _set_str(PKEY_AppUserModel_RelaunchDisplayNameResource, display_name)
            if icon_path is not None and icon_path.exists():
                _set_str(PKEY_AppUserModel_RelaunchIconResource, f"{icon_path.resolve()},0")
            if relaunch_command:
                _set_str(PKEY_AppUserModel_RelaunchCommand, relaunch_command)

            # IPropertyStore::Commit (slot 7)
            _com_vtable_call(store, 7, ctypes.HRESULT, [])
            ok = True
    except Exception:
        pass
    finally:
        if store.value:
            try:
                _com_vtable_call(store, 2, wintypes.ULONG, [])  # Release
            except Exception:
                pass

    if icon_path is not None and icon_path.exists():
        try:
            h_big = _load_icon_handle(icon_path, 48)
            h_small = _load_icon_handle(icon_path, 16)
            if h_big:
                user32.SendMessageW(wintypes.HWND(hwnd), WM_SETICON, ICON_BIG, h_big)
            if h_small:
                user32.SendMessageW(wintypes.HWND(hwnd), WM_SETICON, ICON_SMALL, h_small)
        except Exception:
            pass

    return ok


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
    app_id: str | None = None,
    display_name: str | None = None,
    icon_path: Path | None = None,
    relaunch_command: str | None = None,
) -> dict[str, object]:
    """Locate a window by title substring and apply taskbar identity, topmost, position, size."""
    deadline = time.monotonic() + max(0.0, wait_seconds)
    hwnd = find_window_by_title_substring(title_substring)
    while hwnd is None and time.monotonic() < deadline:
        time.sleep(0.08)
        hwnd = find_window_by_title_substring(title_substring)

    if hwnd is None:
        return {"found": False}

    taskbar_applied = False
    if app_id:
        taskbar_applied = apply_taskbar_identity(
            hwnd,
            app_id=app_id,
            display_name=display_name or title_substring,
            icon_path=icon_path,
            relaunch_command=relaunch_command,
        )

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
        flags |= SWP_NOZORDER
        insert_after = ctypes.c_void_p(0)

    if topmost is not None or x is not None or width is not None:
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
        "taskbar_applied": taskbar_applied,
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


def open_folder_in_explorer(folder_path: Path) -> str:
    """Open a folder reliably in Windows File Explorer from any worker thread."""
    target = Path(folder_path).resolve()
    target.mkdir(parents=True, exist_ok=True)
    norm = os.path.normpath(str(target))

    windir = Path(os.environ.get("WINDIR", r"C:\Windows"))
    explorer = windir / "explorer.exe"
    if explorer.exists():
        subprocess.Popen([str(explorer), norm], close_fds=True)
        return norm

    # Fallback: COM-initialized ShellExecuteW
    return open_file_in_shell(target)


def open_file_in_shell(file_path: Path) -> str:
    """Open a file with its default Windows application, initializing COM STA on worker threads."""
    target = Path(file_path).resolve()
    norm = os.path.normpath(str(target))

    ole32 = ctypes.windll.ole32
    hr_init = ole32.CoInitializeEx(None, 2)  # COINIT_APARTMENTTHREADED
    need_uninit = hr_init in (0, 1)
    try:
        os.startfile(norm)
    finally:
        if need_uninit:
            ole32.CoUninitialize()
    return norm
