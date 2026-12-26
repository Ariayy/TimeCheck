"""Local human-readable CSV storage with atomic writes and daily backups.

Primary data file: data/worklogs.csv (UTF-8 with BOM for seamless Excel compatibility).
Columns strictly match user specification:
    日期,工数时长,作业内容
"""

from __future__ import annotations

import csv
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import threading
from pathlib import Path
from typing import Any

CSV_HEADERS = ["日期", "工数时长", "作业内容"]
MAX_BACKUPS = 30

DEFAULT_SETTINGS: dict[str, Any] = {
    "theme": "light",
    "daily_goal": 8.0,
    "quick_hours": [0.5, 1, 1.5, 2, 4, 8],
    "widget_pinned": True,
    "widget_compact": False,
    "startup_mode": "main",
}


def format_hours(value: float) -> str:
    """Format hours cleanly (e.g. 2 -> '2', 2.5 -> '2.5', 1.25 -> '1.25')."""
    rounded = round(float(value), 2)
    text = f"{rounded:.2f}".rstrip("0").rstrip(".")
    return text if text else "0"


_CN_DIGITS = {
    "零": 0,
    "〇": 0,
    "一": 1,
    "二": 2,
    "两": 2,
    "兩": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
    "七": 7,
    "八": 8,
    "九": 9,
}


def _cn_to_number(token: str) -> float | None:
    """Convert simple Chinese numerals (e.g. '两', '十二', '一点五', '半') to float."""
    t = token.strip()
    if not t:
        return None
    if t == "半":
        return 0.5
    try:
        return float(t)
    except ValueError:
        pass
    if "点" in t:
        left, right = t.split("点", 1)
        int_part = _cn_to_number(left) if left else 0.0
        if int_part is None:
            return None
        frac_digits = "".join(str(_CN_DIGITS[ch]) for ch in right if ch in _CN_DIGITS)
        if not frac_digits or len(frac_digits) != len(right):
            return None
        return float(f"{int(int_part)}.{frac_digits}")
    if t in _CN_DIGITS:
        return float(_CN_DIGITS[t])
    if "十" in t:
        left, right = t.split("十", 1)
        tens = 1 if left == "" else _CN_DIGITS.get(left)
        ones = 0 if right == "" else _CN_DIGITS.get(right)
        if tens is not None and ones is not None:
            return float(tens * 10 + ones)
    return None


def parse_hours(raw: Any) -> float:
    """Parse and validate hours value (supports decimals, units, and Chinese expressions)."""
    if isinstance(raw, (int, float)):
        val = float(raw)
    else:
        s = str(raw).strip().lower()
        s = s.replace("，", ".").replace("。", ".").replace(" ", "")
        val = None

        # Plain number or number with h/hr/小时
        plain = re.sub(r"(个小时|小时|时|hours?|hrs?|h)$", "", s)
        try:
            val = float(plain)
        except ValueError:
            val = None

        # Compound "X小时Y分" or "X小时半" or "X个半小时"
        if val is None:
            m_half = re.fullmatch(r"(.+?)个半(?:小时|时)?", s)
            if m_half:
                base = _cn_to_number(m_half.group(1))
                if base is not None:
                    val = base + 0.5

        if val is None:
            m_hm = re.fullmatch(r"(.+?)(?:个小时|小时|时)(?:零)?(.+?)(?:分钟|分)?", s)
            if m_hm:
                h_part = _cn_to_number(m_hm.group(1))
                m_str = m_hm.group(2)
                if h_part is not None:
                    if m_str == "半":
                        val = h_part + 0.5
                    else:
                        m_part = _cn_to_number(m_str)
                        if m_part is not None:
                            val = h_part + (m_part / 60.0)

        # Minutes only: "90分钟", "30分", "45min"
        if val is None:
            m_min = re.fullmatch(r"(.+?)(?:分钟|分|mins?|m)", s)
            if m_min:
                m_part = _cn_to_number(m_min.group(1))
                if m_part is not None:
                    val = m_part / 60.0

        # Chinese hours: "两小时", "半小时", "二点五小时"
        if val is None:
            m_cn = re.fullmatch(r"(.+?)(?:个小时|小时|时)?", s)
            if m_cn:
                val = _cn_to_number(m_cn.group(1))

        if val is None:
            raise ValueError("工数时长格式不正确，请输入数字（如 2 或 1.5）")

    if val <= 0 or val > 24:
        raise ValueError("工数时长必须在 0 到 24 小时之间")
    return round(val, 2)


def validate_date(raw: Any) -> str:
    """Validate and normalize date to YYYY-MM-DD."""
    s = str(raw).strip().replace("/", "-")
    parsed = dt.date.fromisoformat(s)
    return parsed.isoformat()


class WorklogStorage:
    """Thread-safe local storage backed by plain UTF-8-BOM CSV."""

    def __init__(self, base_dir: Path) -> None:
        self.base_dir = Path(base_dir)
        self.data_dir = self.base_dir / "data"
        self.backup_dir = self.data_dir / "backups"
        self.csv_path = self.data_dir / "worklogs.csv"
        self.settings_path = self.data_dir / "settings.json"
        self._lock = threading.RLock()
        self._ensure_initialized()

    def _ensure_initialized(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        if not self.csv_path.exists():
            self._write_rows_atomic([])
        if not self.settings_path.exists():
            self._save_settings_atomic(dict(DEFAULT_SETTINGS))

    def _read_csv_text(self) -> str:
        """Read CSV gracefully, supporting UTF-8-BOM, UTF-8, and GB18030 (Excel legacy)."""
        raw_bytes = self.csv_path.read_bytes()
        for enc in ("utf-8-sig", "utf-8", "gb18030"):
            try:
                return raw_bytes.decode(enc)
            except UnicodeDecodeError:
                continue
        return raw_bytes.decode("utf-8", errors="replace")

    def _compute_version(self) -> str:
        if not self.csv_path.exists():
            return "empty"
        return hashlib.sha256(self.csv_path.read_bytes()).hexdigest()[:16]

    def _read_rows_unlocked(self) -> list[dict[str, Any]]:
        if not self.csv_path.exists():
            return []
        text = self._read_csv_text()
        lines = text.splitlines()
        if not lines:
            return []

        reader = csv.reader(lines)
        rows_raw = list(reader)
        if not rows_raw:
            return []

        start_idx = 0
        first = [c.strip() for c in rows_raw[0]]
        if len(first) >= 3 and (
            first[0] in ("日期", "date", "Date")
            or "工数" in first[1]
            or "作业" in first[2]
        ):
            start_idx = 1

        records: list[dict[str, Any]] = []
        for idx, row in enumerate(rows_raw[start_idx:]):
            if not any(cell.strip() for cell in row):
                continue
            date_str = row[0].strip() if len(row) > 0 else ""
            hours_str = row[1].strip() if len(row) > 1 else "0"
            content_str = row[2].strip() if len(row) > 2 else ""

            try:
                norm_date = validate_date(date_str)
            except Exception:
                norm_date = date_str

            try:
                hours_val = round(float(hours_str.lower().replace("小时", "").replace("h", "").strip()), 2)
            except Exception:
                hours_val = 0.0

            records.append(
                {
                    "id": idx,
                    "date": norm_date,
                    "hours": hours_val,
                    "hours_text": format_hours(hours_val),
                    "content": content_str,
                }
            )
        return records

    def _write_rows_atomic(self, rows: list[tuple[str, str, str]]) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        tmp_path = self.csv_path.with_suffix(".csv.tmp")
        with open(tmp_path, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(CSV_HEADERS)
            writer.writerows(rows)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, self.csv_path)

    def _maybe_daily_backup(self, force: bool = False) -> Path | None:
        if not self.csv_path.exists():
            return None
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        today = dt.date.today().strftime("%Y%m%d")
        if force:
            stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
            target = self.backup_dir / f"worklogs_{stamp}.csv"
        else:
            target = self.backup_dir / f"worklogs_{today}.csv"
            if target.exists():
                return target
        shutil.copy2(self.csv_path, target)
        self._prune_backups()
        return target

    def _prune_backups(self) -> None:
        backups = sorted(
            self.backup_dir.glob("worklogs_*.csv"),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for old in backups[MAX_BACKUPS:]:
            try:
                old.unlink()
            except OSError:
                pass

    def list_entries(self) -> dict[str, Any]:
        with self._lock:
            entries = self._read_rows_unlocked()
            return {
                "entries": entries,
                "version": self._compute_version(),
                "csv_path": str(self.csv_path),
            }

    def add_entry(self, date_raw: Any, hours_raw: Any, content_raw: Any) -> dict[str, Any]:
        date_str = validate_date(date_raw)
        hours_val = parse_hours(hours_raw)
        content_str = str(content_raw).strip()
        if not content_str:
            raise ValueError("作业内容不能为空")

        with self._lock:
            entries = self._read_rows_unlocked()
            self._maybe_daily_backup(force=False)
            rows = [(e["date"], format_hours(e["hours"]), e["content"]) for e in entries]
            rows.append((date_str, format_hours(hours_val), content_str))
            self._write_rows_atomic(rows)
            new_entries = self._read_rows_unlocked()
            return {
                "entry": new_entries[-1],
                "entries": new_entries,
                "version": self._compute_version(),
            }

    def update_entry(
        self,
        entry_id: int,
        date_raw: Any,
        hours_raw: Any,
        content_raw: Any,
    ) -> dict[str, Any]:
        date_str = validate_date(date_raw)
        hours_val = parse_hours(hours_raw)
        content_str = str(content_raw).strip()
        if not content_str:
            raise ValueError("作业内容不能为空")

        with self._lock:
            entries = self._read_rows_unlocked()
            if entry_id < 0 or entry_id >= len(entries):
                raise IndexError("记录不存在或已被修改，请刷新后重试")
            self._maybe_daily_backup(force=False)
            rows = [(e["date"], format_hours(e["hours"]), e["content"]) for e in entries]
            rows[entry_id] = (date_str, format_hours(hours_val), content_str)
            self._write_rows_atomic(rows)
            new_entries = self._read_rows_unlocked()
            return {
                "entry": new_entries[entry_id],
                "entries": new_entries,
                "version": self._compute_version(),
            }

    def delete_entry(self, entry_id: int) -> dict[str, Any]:
        with self._lock:
            entries = self._read_rows_unlocked()
            if entry_id < 0 or entry_id >= len(entries):
                raise IndexError("记录不存在或已被删除")
            self._maybe_daily_backup(force=False)
            rows = [
                (e["date"], format_hours(e["hours"]), e["content"])
                for idx, e in enumerate(entries)
                if idx != entry_id
            ]
            self._write_rows_atomic(rows)
            new_entries = self._read_rows_unlocked()
            return {
                "entries": new_entries,
                "version": self._compute_version(),
            }

    def create_manual_backup(self) -> dict[str, Any]:
        with self._lock:
            path = self._maybe_daily_backup(force=True)
            return {
                "backup_path": str(path) if path else "",
                "backups": self.list_backups(),
            }

    def list_backups(self) -> list[dict[str, Any]]:
        with self._lock:
            if not self.backup_dir.exists():
                return []
            items: list[dict[str, Any]] = []
            for p in sorted(
                self.backup_dir.glob("worklogs_*.csv"),
                key=lambda x: x.stat().st_mtime,
                reverse=True,
            ):
                stat = p.stat()
                items.append(
                    {
                        "name": p.name,
                        "path": str(p),
                        "size": stat.st_size,
                        "modified": dt.datetime.fromtimestamp(stat.st_mtime).strftime(
                            "%Y-%m-%d %H:%M:%S"
                        ),
                    }
                )
            return items

    def get_settings(self) -> dict[str, Any]:
        with self._lock:
            if not self.settings_path.exists():
                return dict(DEFAULT_SETTINGS)
            try:
                loaded = json.loads(self.settings_path.read_text(encoding="utf-8"))
                merged = dict(DEFAULT_SETTINGS)
                merged.update(loaded)
                return merged
            except Exception:
                return dict(DEFAULT_SETTINGS)

    def _save_settings_atomic(self, settings: dict[str, Any]) -> None:
        tmp = self.settings_path.with_suffix(".json.tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(settings, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.settings_path)

    def update_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            current = self.get_settings()
            if "theme" in patch and patch["theme"] in ("light", "dark"):
                current["theme"] = patch["theme"]
            if "daily_goal" in patch:
                goal = float(patch["daily_goal"])
                if 0.5 <= goal <= 24:
                    current["daily_goal"] = round(goal, 1)
            if "widget_pinned" in patch:
                current["widget_pinned"] = bool(patch["widget_pinned"])
            if "widget_compact" in patch:
                current["widget_compact"] = bool(patch["widget_compact"])
            if "startup_mode" in patch and patch["startup_mode"] in ("main", "widget"):
                current["startup_mode"] = patch["startup_mode"]
            self._save_settings_atomic(current)
            return current
