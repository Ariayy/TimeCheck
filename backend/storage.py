"""Monthly local human-readable CSV storage with atomic writes and monthly backups.

Storage layout:
- One UTF-8-BOM CSV file per natural month: data/worklogs_YYYY-MM.csv
- Monthly backups in data/backups/worklogs_YYYY-MM.csv (one file per month)
- Exact 10-column schema (Excel / WPS directly readable & export-ready):
    管理項番,外部案件番号,REDMINE,担当者,対応者,作業開始日,作業終了日,作業項目,作業内容詳細,作業工数（h）
"""

from __future__ import annotations

import csv
import datetime as dt
import hashlib
import io
import json
import os
import re
import shutil
import threading
from pathlib import Path
from typing import Any

CSV_HEADERS = [
    "管理項番",
    "外部案件番号",
    "REDMINE",
    "担当者",
    "対応者",
    "作業開始日",
    "作業終了日",
    "作業項目",
    "作業内容詳細",
    "作業工数（h）",
]

MONTH_FILE_RE = re.compile(r"^worklogs_(\d{4}-\d{2})\.csv$")
MONTH_STR_RE = re.compile(r"^\d{4}-\d{2}$")
REDMINE_RE = re.compile(r"(#\d{5})\d*")

DEFAULT_SETTINGS: dict[str, Any] = {
    "theme": "light",
    "daily_goal": 8.0,
    "quick_hours": [0.5, 1, 1.5, 2, 4, 8],
    "widget_pinned": True,
    "widget_compact": False,
    "startup_mode": "main",
    "assignees": [],
    "work_items": ["設計", "開発", "テスト", "調査", "保守", "その他"],
    "handler": "",
    "last_assignee": "",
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

        plain = re.sub(r"(个小时|小时|时|hours?|hrs?|h)$", "", s)
        try:
            val = float(plain)
        except ValueError:
            val = None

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

        if val is None:
            m_min = re.fullmatch(r"(.+?)(?:分钟|分|mins?|m)", s)
            if m_min:
                m_part = _cn_to_number(m_min.group(1))
                if m_part is not None:
                    val = m_part / 60.0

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


def validate_month(raw: Any) -> str:
    """Validate YYYY-MM month key."""
    s = str(raw).strip().replace("/", "-")
    if not MONTH_STR_RE.fullmatch(s):
        raise ValueError("月份格式应为 YYYY-MM")
    year, month = int(s[:4]), int(s[5:7])
    if month < 1 or month > 12 or year < 1970 or year > 2100:
        raise ValueError("月份超出有效范围")
    return s


def extract_redmine(text: str) -> str:
    """Extract '#' + first 5 digits when '#' is followed by 5 or more digits (e.g. '#1234567' -> '#12345')."""
    matches = REDMINE_RE.findall(str(text or ""))
    if not matches:
        return ""
    unique = list(dict.fromkeys(matches))
    return " ".join(unique)


def _decode_csv_bytes(raw_bytes: bytes) -> str:
    """Decode CSV gracefully, supporting UTF-8-BOM, UTF-8, and GB18030 (Excel legacy)."""
    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode("utf-8", errors="replace")


def _row_to_tuple(entry: dict[str, Any]) -> tuple[str, ...]:
    return (
        str(entry.get("mgmt_no", "")),
        str(entry.get("ext_case_no", "-")),
        str(entry.get("redmine", "")),
        str(entry.get("assignee", "")),
        str(entry.get("handler", "")),
        str(entry.get("start_date", "")),
        str(entry.get("end_date", "")),
        str(entry.get("work_item", "")),
        str(entry.get("content", "")),
        format_hours(entry.get("hours", 0)),
    )


class WorklogStorage:
    """Thread-safe local storage partitioned by natural month (data/worklogs_YYYY-MM.csv)."""

    def __init__(self, base_dir: Path) -> None:
        self.base_dir = Path(base_dir)
        self.config_dir = self.base_dir / "config"
        self.data_dir = self.base_dir / "data"
        self.backup_dir = self.data_dir / "backups"
        self.legacy_csv_path = self.data_dir / "worklogs.csv"
        self.legacy_settings_path = self.data_dir / "settings.json"
        self.settings_path = self.config_dir / "settings.json"
        self._lock = threading.RLock()
        self._ensure_initialized()

    def month_csv_path(self, month: str) -> Path:
        m = validate_month(month)
        return self.data_dir / f"worklogs_{m}.csv"

    def month_backup_path(self, month: str) -> Path:
        m = validate_month(month)
        return self.backup_dir / f"worklogs_{m}.csv"

    def current_month(self) -> str:
        return dt.date.today().strftime("%Y-%m")

    def _ensure_initialized(self) -> None:
        self.config_dir.mkdir(parents=True, exist_ok=True)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        # Migrate legacy data/settings.json -> config/settings.json so data/ stays pure CSV
        if self.legacy_settings_path.exists():
            if not self.settings_path.exists():
                shutil.move(str(self.legacy_settings_path), str(self.settings_path))
            else:
                self.legacy_settings_path.unlink(missing_ok=True)
        # Clean up legacy runtime file if left in data/
        legacy_runtime = self.data_dir / ".runtime.json"
        if legacy_runtime.exists():
            try:
                legacy_runtime.unlink()
            except OSError:
                pass
        if not self.settings_path.exists():
            self._save_settings_atomic(dict(DEFAULT_SETTINGS))
        self._migrate_legacy_csv_if_needed()
        cur_path = self.month_csv_path(self.current_month())
        if not cur_path.exists():
            self._write_month_rows_atomic(self.current_month(), [])

    def _migrate_legacy_csv_if_needed(self) -> None:
        """Migrate legacy 3-column data/worklogs.csv into monthly 10-column CSV files."""
        if not self.legacy_csv_path.exists():
            return
        try:
            text = _decode_csv_bytes(self.legacy_csv_path.read_bytes())
            rows_raw = list(csv.reader(text.splitlines()))
            if not rows_raw:
                self.legacy_csv_path.unlink(missing_ok=True)
                return

            start_idx = 0
            first = [c.strip() for c in rows_raw[0]]
            if len(first) >= 3 and (
                first[0] in ("日期", "date", "Date")
                or "工数" in first[1]
                or "作业" in first[2]
            ):
                start_idx = 1

            settings = self.get_settings()
            handler = str(settings.get("handler", "")).strip()
            by_month: dict[str, list[dict[str, Any]]] = {}

            for row in rows_raw[start_idx:]:
                if not any(cell.strip() for cell in row):
                    continue
                date_str = row[0].strip() if len(row) > 0 else ""
                hours_str = row[1].strip() if len(row) > 1 else "0"
                content_str = row[2].strip() if len(row) > 2 else ""
                try:
                    norm_date = validate_date(date_str)
                except Exception:
                    norm_date = dt.date.today().isoformat()
                try:
                    hrs = parse_hours(hours_str)
                except Exception:
                    hrs = 0.0
                month = norm_date[:7]
                by_month.setdefault(month, []).append(
                    {
                        "mgmt_no": "",
                        "ext_case_no": "-",
                        "redmine": extract_redmine(content_str),
                        "assignee": "",
                        "handler": handler,
                        "start_date": norm_date,
                        "end_date": norm_date,
                        "work_item": "",
                        "content": content_str,
                        "hours": hrs,
                    }
                )

            if by_month:
                for month, items in by_month.items():
                    existing = self._read_month_rows_unlocked(month)
                    combined = [_row_to_tuple(e) for e in existing] + [
                        _row_to_tuple(it) for it in items
                    ]
                    self._write_month_rows_atomic(month, combined)
                    self._sync_month_backup_unlocked(month)
                legacy_bak = self.backup_dir / "legacy_worklogs_migrated.csv"
                if not legacy_bak.exists():
                    shutil.copy2(self.legacy_csv_path, legacy_bak)
            self.legacy_csv_path.unlink(missing_ok=True)
        except Exception:
            pass

    def _list_month_keys_unlocked(self) -> list[str]:
        months: list[str] = []
        if self.data_dir.exists():
            for p in self.data_dir.iterdir():
                if not p.is_file():
                    continue
                m = MONTH_FILE_RE.match(p.name)
                if m:
                    months.append(m.group(1))
        cur = self.current_month()
        if cur not in months:
            months.append(cur)
        months.sort(reverse=True)
        return months

    def _read_month_rows_unlocked(self, month: str) -> list[dict[str, Any]]:
        path = self.month_csv_path(month)
        if not path.exists():
            return []
        text = _decode_csv_bytes(path.read_bytes())
        lines = text.splitlines()
        if not lines:
            return []

        rows_raw = list(csv.reader(lines))
        if not rows_raw:
            return []

        first = [c.strip() for c in rows_raw[0]]
        is_10col = len(first) >= 10 and (
            first[0] == "管理項番" or "作業開始日" in first or "作業工数" in first[-1]
        )
        is_3col = (
            not is_10col
            and len(first) >= 3
            and (first[0] in ("日期", "date", "Date") or "工数" in first[1])
        )
        start_idx = 1 if (is_10col or is_3col) else 0

        records: list[dict[str, Any]] = []
        for idx, row in enumerate(rows_raw[start_idx:]):
            if not any(cell.strip() for cell in row):
                continue

            if len(row) >= 10 or is_10col:
                padded = list(row) + [""] * max(0, 10 - len(row))
                mgmt_no = padded[0].strip()
                ext_case_no = padded[1].strip() if padded[1].strip() != "" else "-"
                redmine = padded[2].strip()
                assignee = padded[3].strip()
                handler = padded[4].strip()
                start_raw = padded[5].strip()
                end_raw = padded[6].strip() or start_raw
                work_item = padded[7].strip()
                content = padded[8].strip()
                hours_raw = padded[9].strip()
            else:
                mgmt_no = ""
                ext_case_no = "-"
                assignee = ""
                handler = ""
                start_raw = row[0].strip() if len(row) > 0 else ""
                end_raw = start_raw
                work_item = ""
                hours_raw = row[1].strip() if len(row) > 1 else "0"
                content = row[2].strip() if len(row) > 2 else ""
                redmine = extract_redmine(content)

            try:
                norm_start = validate_date(start_raw)
            except Exception:
                norm_start = start_raw
            try:
                norm_end = validate_date(end_raw)
            except Exception:
                norm_end = norm_start

            try:
                hours_val = parse_hours(hours_raw)
            except Exception:
                try:
                    hours_val = round(float(hours_raw), 2)
                except Exception:
                    hours_val = 0.0

            records.append(
                {
                    "id": f"{month}:{idx}",
                    "month": month,
                    "row_index": idx,
                    "mgmt_no": mgmt_no,
                    "ext_case_no": ext_case_no,
                    "redmine": redmine,
                    "assignee": assignee,
                    "handler": handler,
                    "start_date": norm_start,
                    "end_date": norm_end,
                    "date": norm_start,
                    "work_item": work_item,
                    "content": content,
                    "hours": hours_val,
                    "hours_text": format_hours(hours_val),
                }
            )
        return records

    def _write_month_rows_atomic(self, month: str, rows: list[tuple[str, ...]]) -> Path:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        target = self.month_csv_path(month)
        tmp_path = target.with_suffix(".csv.tmp")
        with open(tmp_path, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(CSV_HEADERS)
            writer.writerows(rows)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, target)
        return target

    def _sync_month_backup_unlocked(self, month: str) -> Path | None:
        """Keep one clean monthly backup file per month: data/backups/worklogs_YYYY-MM.csv."""
        src = self.month_csv_path(month)
        if not src.exists():
            return None
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        dst = self.month_backup_path(month)
        tmp = dst.with_suffix(".csv.tmp")
        shutil.copy2(src, tmp)
        os.replace(tmp, dst)
        return dst

    def _compute_version_unlocked(self) -> str:
        h = hashlib.sha256()
        for month in sorted(self._list_month_keys_unlocked()):
            p = self.month_csv_path(month)
            if p.exists():
                h.update(month.encode("ascii"))
                h.update(p.read_bytes())
        return h.hexdigest()[:16]

    def _read_all_entries_unlocked(self) -> list[dict[str, Any]]:
        all_entries: list[dict[str, Any]] = []
        for month in sorted(self._list_month_keys_unlocked()):
            all_entries.extend(self._read_month_rows_unlocked(month))
        return all_entries

    def list_entries(self) -> dict[str, Any]:
        with self._lock:
            months = self._list_month_keys_unlocked()
            entries = self._read_all_entries_unlocked()
            cur_month = self.current_month()
            return {
                "entries": entries,
                "months": months,
                "current_month": cur_month,
                "csv_path": str(self.month_csv_path(cur_month)),
                "version": self._compute_version_unlocked(),
            }

    def _normalize_entry_payload(
        self,
        payload: dict[str, Any],
        *,
        existing: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        settings = self.get_settings()

        start_raw = payload.get("start_date") or payload.get("date")
        if not start_raw and existing:
            start_raw = existing["start_date"]
        start_date = validate_date(start_raw)

        end_raw = payload.get("end_date")
        if end_raw is None or str(end_raw).strip() == "":
            end_date = existing["end_date"] if (existing and "end_date" not in payload and "start_date" not in payload) else start_date
        else:
            end_date = validate_date(end_raw)
        if end_date < start_date:
            end_date = start_date

        hours_raw = payload.get("hours")
        if hours_raw is None and existing:
            hours_raw = existing["hours"]
        hours_val = parse_hours(hours_raw)

        content_raw = payload.get("content")
        if content_raw is None and existing:
            content_raw = existing["content"]
        content = str(content_raw or "").strip()
        if not content:
            raise ValueError("作业内容详细不能为空")

        if "mgmt_no" in payload:
            mgmt_no = str(payload.get("mgmt_no") or "").strip()
        else:
            mgmt_no = existing["mgmt_no"] if existing else ""

        if "ext_case_no" in payload:
            ext_val = str(payload.get("ext_case_no") or "").strip()
            ext_case_no = ext_val if ext_val != "" else "-"
        else:
            ext_case_no = existing["ext_case_no"] if existing else "-"

        if "assignee" in payload:
            assignee = str(payload.get("assignee") or "").strip()
        else:
            assignee = existing["assignee"] if existing else ""

        if "handler" in payload:
            handler = str(payload.get("handler") or "").strip()
        elif existing is not None:
            handler = existing["handler"]
        else:
            handler = str(settings.get("handler", "")).strip()

        if "work_item" in payload:
            work_item = str(payload.get("work_item") or "").strip()
        else:
            work_item = existing["work_item"] if existing else ""

        auto_redmine = extract_redmine(content)
        if "redmine" in payload and payload.get("redmine") is not None:
            manual_rm = str(payload.get("redmine") or "").strip()
            if existing is None and manual_rm == "":
                redmine = auto_redmine
            else:
                redmine = manual_rm
        elif existing is not None:
            old_auto = extract_redmine(existing.get("content", ""))
            old_rm = existing.get("redmine", "")
            if content != existing.get("content", "") and (old_rm == "" or old_rm == old_auto):
                redmine = auto_redmine
            else:
                redmine = old_rm
        else:
            redmine = auto_redmine

        return {
            "mgmt_no": mgmt_no,
            "ext_case_no": ext_case_no,
            "redmine": redmine,
            "assignee": assignee,
            "handler": handler,
            "start_date": start_date,
            "end_date": end_date,
            "work_item": work_item,
            "content": content,
            "hours": hours_val,
        }

    def add_entry(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            item = self._normalize_entry_payload(payload, existing=None)
            month = item["start_date"][:7]
            existing_rows = self._read_month_rows_unlocked(month)
            self._sync_month_backup_unlocked(month)

            rows = [_row_to_tuple(e) for e in existing_rows]
            rows.append(_row_to_tuple(item))
            self._write_month_rows_atomic(month, rows)
            if not self.month_backup_path(month).exists():
                self._sync_month_backup_unlocked(month)

            if item["assignee"]:
                cur_settings = self.get_settings()
                if cur_settings.get("last_assignee") != item["assignee"]:
                    cur_settings["last_assignee"] = item["assignee"]
                    self._save_settings_atomic(cur_settings)

            new_month_entries = self._read_month_rows_unlocked(month)
            state = self.list_entries()
            state["entry"] = new_month_entries[-1]
            state["backups"] = self.list_backups()
            return state

    def update_entry(self, month: str, row_index: int, payload: dict[str, Any]) -> dict[str, Any]:
        src_month = validate_month(month)
        with self._lock:
            src_entries = self._read_month_rows_unlocked(src_month)
            if row_index < 0 or row_index >= len(src_entries):
                raise IndexError("记录不存在或已被修改，请刷新后重试")

            existing = src_entries[row_index]
            updated = self._normalize_entry_payload(payload, existing=existing)
            dst_month = updated["start_date"][:7]

            if dst_month == src_month:
                self._sync_month_backup_unlocked(src_month)
                rows = [_row_to_tuple(e) for e in src_entries]
                rows[row_index] = _row_to_tuple(updated)
                self._write_month_rows_atomic(src_month, rows)
                updated_entry = self._read_month_rows_unlocked(src_month)[row_index]
            else:
                self._sync_month_backup_unlocked(src_month)
                self._sync_month_backup_unlocked(dst_month)
                src_rows = [
                    _row_to_tuple(e) for i, e in enumerate(src_entries) if i != row_index
                ]
                dst_entries = self._read_month_rows_unlocked(dst_month)
                dst_rows = [_row_to_tuple(e) for e in dst_entries]
                dst_rows.append(_row_to_tuple(updated))
                self._write_month_rows_atomic(src_month, src_rows)
                self._write_month_rows_atomic(dst_month, dst_rows)
                if not self.month_backup_path(dst_month).exists():
                    self._sync_month_backup_unlocked(dst_month)
                updated_entry = self._read_month_rows_unlocked(dst_month)[-1]

            state = self.list_entries()
            state["entry"] = updated_entry
            state["backups"] = self.list_backups()
            return state

    def delete_entry(self, month: str, row_index: int) -> dict[str, Any]:
        src_month = validate_month(month)
        with self._lock:
            src_entries = self._read_month_rows_unlocked(src_month)
            if row_index < 0 or row_index >= len(src_entries):
                raise IndexError("记录不存在或已被删除")
            self._sync_month_backup_unlocked(src_month)
            rows = [
                _row_to_tuple(e) for i, e in enumerate(src_entries) if i != row_index
            ]
            self._write_month_rows_atomic(src_month, rows)
            state = self.list_entries()
            state["backups"] = self.list_backups()
            return state

    def export_month_csv_bytes(self, month: str | None = None) -> tuple[str, bytes]:
        """Export exact 10-column UTF-8-BOM CSV for a natural month (default current month)."""
        target_month = validate_month(month) if month else self.current_month()
        with self._lock:
            entries = self._read_month_rows_unlocked(target_month)
            entries.sort(key=lambda e: (e["start_date"], e["row_index"]))
            settings = self.get_settings()
            default_handler = str(settings.get("handler", "")).strip()

            buf = io.StringIO()
            writer = csv.writer(buf, lineterminator="\r\n")
            writer.writerow(CSV_HEADERS)
            for e in entries:
                handler = e["handler"] or default_handler
                ext_case_no = e["ext_case_no"] if e["ext_case_no"] != "" else "-"
                redmine = e["redmine"] if e["redmine"] != "" else extract_redmine(e["content"])
                writer.writerow(
                    [
                        e["mgmt_no"],
                        ext_case_no,
                        redmine,
                        e["assignee"],
                        handler,
                        e["start_date"],
                        e["end_date"],
                        e["work_item"],
                        e["content"],
                        format_hours(e["hours"]),
                    ]
                )
            filename = f"worklogs_{target_month}.csv"
            return filename, buf.getvalue().encode("utf-8-sig")

    def create_monthly_backup(self, month: str | None = None) -> dict[str, Any]:
        """Refresh monthly backup file(s) in data/backups/worklogs_YYYY-MM.csv."""
        with self._lock:
            if month:
                target_months = [validate_month(month)]
            else:
                target_months = self._list_month_keys_unlocked()
            last_path: Path | None = None
            for m in target_months:
                p = self._sync_month_backup_unlocked(m)
                if p:
                    last_path = p
            return {
                "backup_path": str(last_path) if last_path else "",
                "backups": self.list_backups(),
            }

    def list_backups(self) -> list[dict[str, Any]]:
        with self._lock:
            if not self.backup_dir.exists():
                return []
            items: list[dict[str, Any]] = []
            for p in sorted(
                self.backup_dir.glob("worklogs_*.csv"),
                key=lambda x: x.name,
                reverse=True,
            ):
                if not MONTH_FILE_RE.match(p.name):
                    continue
                stat = p.stat()
                items.append(
                    {
                        "name": p.name,
                        "month": p.stem.replace("worklogs_", ""),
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
                if not isinstance(merged.get("assignees"), list):
                    merged["assignees"] = []
                if not isinstance(merged.get("work_items"), list):
                    merged["work_items"] = list(DEFAULT_SETTINGS["work_items"])
                merged["handler"] = str(merged.get("handler") or "").strip()
                merged["last_assignee"] = str(merged.get("last_assignee") or "").strip()
                return merged
            except Exception:
                return dict(DEFAULT_SETTINGS)

    def _save_settings_atomic(self, settings: dict[str, Any]) -> None:
        self.config_dir.mkdir(parents=True, exist_ok=True)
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
            if "assignees" in patch and isinstance(patch["assignees"], list):
                cleaned: list[str] = []
                seen: set[str] = set()
                for item in patch["assignees"]:
                    name = str(item or "").strip()
                    if name and name not in seen:
                        seen.add(name)
                        cleaned.append(name)
                current["assignees"] = cleaned
            if "work_items" in patch and isinstance(patch["work_items"], list):
                cleaned_items: list[str] = []
                seen_items: set[str] = set()
                for item in patch["work_items"]:
                    label = str(item or "").strip()
                    if label and label not in seen_items:
                        seen_items.add(label)
                        cleaned_items.append(label)
                current["work_items"] = cleaned_items
            if "handler" in patch:
                current["handler"] = str(patch["handler"] or "").strip()
            if "last_assignee" in patch:
                current["last_assignee"] = str(patch["last_assignee"] or "").strip()
            self._save_settings_atomic(current)
            return current
