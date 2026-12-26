"""Pure-Python Windows .lnk shortcut manager using official COM IShellLinkW API.

Why this approach avoids antivirus warnings:
- Zero registry writes (no HKCU\\...\\Run tampering)
- Zero PowerShell / WScript / VBS / cmd.exe subprocesses
- Uses the standard user Startup folder (%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup)
- Points directly to the digitally signed pythonw.exe binary
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import sys

STARTUP_SHORTCUT_NAME = "工数手账-TimeCheck.lnk"

# COM GUIDs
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


CLSID_ShellLink = GUID.from_str("{00021401-0000-0000-C000-000000000046}")
IID_IShellLinkW = GUID.from_str("{000214F9-0000-0000-C000-000000000046}")
IID_IPersistFile = GUID.from_str("{0000010B-0000-0000-C000-000000000046}")

CLSCTX_INPROC_SERVER = 1
COINIT_APARTMENTTHREADED = 2
RPC_E_CHANGED_MODE = -2147417850  # 0x80010106
CSIDL_STARTUP = 0x0007
SW_SHOWNORMAL = 1


def _com_vtable_call(ptr: ctypes.c_void_p, slot: int, restype, argtypes, *args):
    vtable = ctypes.cast(ptr, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p)))[0]
    fn_type = ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)
    fn = fn_type(vtable[slot])
    return fn(ptr, *args)


def create_windows_shortcut(
    lnk_path: Path,
    target_path: Path,
    arguments: str = "",
    working_dir: Path | None = None,
    description: str = "",
    icon_path: Path | None = None,
) -> Path:
    """Create a standard Windows .lnk shortcut via IShellLinkW + IPersistFile."""
    ole32 = ctypes.windll.ole32
    hr_init = ole32.CoInitializeEx(None, COINIT_APARTMENTTHREADED)
    need_uninit = hr_init in (0, 1)
    if hr_init < 0 and hr_init != RPC_E_CHANGED_MODE:
        raise OSError(f"CoInitializeEx failed: 0x{hr_init & 0xFFFFFFFF:08X}")

    shell_link = ctypes.c_void_p()
    persist_file = ctypes.c_void_p()
    try:
        hr = ole32.CoCreateInstance(
            ctypes.byref(CLSID_ShellLink),
            None,
            CLSCTX_INPROC_SERVER,
            ctypes.byref(IID_IShellLinkW),
            ctypes.byref(shell_link),
        )
        if hr < 0:
            raise OSError(f"CoCreateInstance(ShellLink) failed: 0x{hr & 0xFFFFFFFF:08X}")

        # IShellLinkW vtable slots:
        # 0: QueryInterface, 1: AddRef, 2: Release
        # 7: SetDescription, 9: SetWorkingDirectory, 11: SetArguments
        # 15: SetShowCmd, 17: SetIconLocation, 20: SetPath
        hr = _com_vtable_call(
            shell_link, 20, ctypes.HRESULT, [wintypes.LPCWSTR], str(target_path)
        )
        if hr < 0:
            raise OSError(f"SetPath failed: 0x{hr & 0xFFFFFFFF:08X}")

        if arguments:
            _com_vtable_call(
                shell_link, 11, ctypes.HRESULT, [wintypes.LPCWSTR], arguments
            )
        if working_dir is not None:
            _com_vtable_call(
                shell_link, 9, ctypes.HRESULT, [wintypes.LPCWSTR], str(working_dir)
            )
        if description:
            _com_vtable_call(
                shell_link, 7, ctypes.HRESULT, [wintypes.LPCWSTR], description
            )
        if icon_path is not None and icon_path.exists():
            _com_vtable_call(
                shell_link,
                17,
                ctypes.HRESULT,
                [wintypes.LPCWSTR, ctypes.c_int],
                str(icon_path),
                0,
            )
        _com_vtable_call(shell_link, 15, ctypes.HRESULT, [ctypes.c_int], SW_SHOWNORMAL)

        # QueryInterface -> IPersistFile
        hr = _com_vtable_call(
            shell_link,
            0,
            ctypes.HRESULT,
            [ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p)],
            ctypes.byref(IID_IPersistFile),
            ctypes.byref(persist_file),
        )
        if hr < 0:
            raise OSError(f"QueryInterface(IPersistFile) failed: 0x{hr & 0xFFFFFFFF:08X}")

        lnk_path.parent.mkdir(parents=True, exist_ok=True)
        # IPersistFile vtable slot 6: Save(pszFileName, fRemember)
        hr = _com_vtable_call(
            persist_file,
            6,
            ctypes.HRESULT,
            [wintypes.LPCWSTR, wintypes.BOOL],
            str(lnk_path),
            True,
        )
        if hr < 0:
            raise OSError(f"IPersistFile.Save failed: 0x{hr & 0xFFFFFFFF:08X}")
        return lnk_path
    finally:
        if persist_file.value:
            _com_vtable_call(persist_file, 2, wintypes.ULONG, [])
        if shell_link.value:
            _com_vtable_call(shell_link, 2, wintypes.ULONG, [])
        if need_uninit:
            ole32.CoUninitialize()


def get_startup_dir() -> Path:
    """Return the current user's Windows Startup folder."""
    buf = ctypes.create_unicode_buffer(wintypes.MAX_PATH)
    hr = ctypes.windll.shell32.SHGetFolderPathW(None, CSIDL_STARTUP, None, 0, buf)
    if hr == 0 and buf.value:
        return Path(buf.value)
    appdata = os.environ.get("APPDATA", "")
    return Path(appdata) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup"


def find_pythonw() -> Path:
    """Find pythonw.exe sibling to current Python interpreter."""
    exe = Path(sys.executable)
    if exe.name.lower() == "pythonw.exe":
        return exe
    candidate = exe.with_name("pythonw.exe")
    if candidate.exists():
        return candidate
    return exe


class StartupManager:
    """Manage auto-start shortcut in Windows Startup folder."""

    def __init__(self, base_dir: Path, startup_dir: Path | None = None) -> None:
        self.base_dir = Path(base_dir)
        self.app_entry = self.base_dir / "app.pyw"
        self.icon_path = self.base_dir / "assets" / "app.ico"
        self._startup_dir_override = Path(startup_dir) if startup_dir else None

    @property
    def startup_dir(self) -> Path:
        if self._startup_dir_override is not None:
            return self._startup_dir_override
        return get_startup_dir()

    @property
    def startup_shortcut(self) -> Path:
        return self.startup_dir / STARTUP_SHORTCUT_NAME

    def is_enabled(self) -> bool:
        try:
            return self.startup_shortcut.exists()
        except OSError:
            return False

    def set_enabled(self, enabled: bool, mode: str = "main") -> dict[str, object]:
        if enabled:
            args = f'"{self.app_entry}" --widget' if mode == "widget" else f'"{self.app_entry}"'
            create_windows_shortcut(
                lnk_path=self.startup_shortcut,
                target_path=find_pythonw(),
                arguments=args,
                working_dir=self.base_dir,
                description="工数手账 TimeCheck - 本地工数记录工具",
                icon_path=self.icon_path if self.icon_path.exists() else None,
            )
        else:
            if self.startup_shortcut.exists():
                self.startup_shortcut.unlink()
        return self.status()

    def status(self) -> dict[str, object]:
        return {
            "enabled": self.is_enabled(),
            "shortcut_path": str(self.startup_shortcut),
            "startup_dir": str(self.startup_dir),
        }

    def create_launcher_shortcut(self, destination: Path, mode: str = "main") -> Path:
        """Create a clean double-click launcher shortcut (main dashboard or floating widget)."""
        if mode == "widget":
            args = f'"{self.app_entry}" --widget'
            desc = "工数小插件 TimeCheck - 桌面悬浮快速记录"
        else:
            args = f'"{self.app_entry}"'
            desc = "工数手账 TimeCheck - 本地工数记录工具"
        return create_windows_shortcut(
            lnk_path=destination,
            target_path=find_pythonw(),
            arguments=args,
            working_dir=self.base_dir,
            description=desc,
            icon_path=self.icon_path if self.icon_path.exists() else None,
        )
