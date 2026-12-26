"""Pure-Python multi-size ICO + PNG icon generator (zero external dependencies).

Generates a crisp, modern rounded-square teal/indigo clock+check icon for Windows
shortcuts and browser favicon.
"""

from __future__ import annotations

import math
from pathlib import Path
import struct
import zlib


def _make_png(width: int, height: int, rgba_bytes: bytes) -> bytes:
    """Encode raw RGBA bytes into a valid PNG."""
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw_rows = bytearray()
    stride = width * 4
    for y in range(height):
        raw_rows.append(0)  # Filter type 0 (None)
        raw_rows.extend(rgba_bytes[y * stride : (y + 1) * stride])

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), level=9)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", idat)
        + chunk(b"IEND", b"")
    )


def _dist_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx, dy = bx - ax, by - ay
    denom = dx * dx + dy * dy
    if denom == 0:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / denom))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def _rounded_rect_sdf(x: float, y: float, half: float, radius: float) -> float:
    qx = abs(x) - (half - radius)
    qy = abs(y) - (half - radius)
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - radius


def _blend(dst: tuple[float, float, float, float], src: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    sa = src[3]
    da = dst[3]
    out_a = sa + da * (1.0 - sa)
    if out_a <= 1e-6:
        return (0.0, 0.0, 0.0, 0.0)
    r = (src[0] * sa + dst[0] * da * (1.0 - sa)) / out_a
    g = (src[1] * sa + dst[1] * da * (1.0 - sa)) / out_a
    b = (src[2] * sa + dst[2] * da * (1.0 - sa)) / out_a
    return (r, g, b, out_a)


def _render_icon_rgba(size: int) -> bytes:
    """Render an anti-aliased modern clock badge icon at the given resolution."""
    out = bytearray(size * size * 4)
    aa = 1.6 / size

    for py in range(size):
        ny = ((py + 0.5) / size) * 2.0 - 1.0
        for px in range(size):
            nx = ((px + 0.5) / size) * 2.0 - 1.0

            # Outer squircle background with soft gradient (deep teal -> indigo)
            bg_d = _rounded_rect_sdf(nx, ny, 0.88, 0.42)
            bg_a = max(0.0, min(1.0, 0.5 - bg_d / aa))
            if bg_a <= 0.0:
                continue

            t = max(0.0, min(1.0, (nx + ny + 1.6) / 3.2))
            # Rich gradient: #0D9488 -> #2563EB
            r = 13 + (37 - 13) * t
            g = 148 + (99 - 148) * t
            b = 136 + (235 - 136) * t
            color = (r, g, b, bg_a)

            # Subtle inner top-left highlight glow
            glow = max(0.0, 1.0 - math.hypot(nx + 0.35, ny + 0.42) / 1.15)
            color = _blend(color, (255.0, 255.0, 255.0, glow * 0.16 * bg_a))

            # Clock outer ring
            dist_c = math.hypot(nx, ny)
            ring_d = abs(dist_c - 0.50) - 0.075
            ring_a = max(0.0, min(1.0, 0.5 - ring_d / aa))
            if ring_a > 0:
                color = _blend(color, (255.0, 255.0, 255.0, ring_a * 0.96))

            # Clock hands (12 o'clock up, and ~4 o'clock right-down like a check/hands)
            d1 = _dist_segment(nx, ny, 0.0, 0.0, 0.0, -0.30) - 0.062
            d2 = _dist_segment(nx, ny, 0.0, 0.0, 0.24, 0.14) - 0.062
            hand_d = min(d1, d2)
            hand_a = max(0.0, min(1.0, 0.5 - hand_d / aa))
            if hand_a > 0:
                color = _blend(color, (255.0, 255.0, 255.0, hand_a))

            # Warm amber accent dot at center
            dot_d = dist_c - 0.08
            dot_a = max(0.0, min(1.0, 0.5 - dot_d / aa))
            if dot_a > 0:
                color = _blend(color, (251.0, 191.0, 36.0, dot_a))

            idx = (py * size + px) * 4
            out[idx] = max(0, min(255, int(round(color[0]))))
            out[idx + 1] = max(0, min(255, int(round(color[1]))))
            out[idx + 2] = max(0, min(255, int(round(color[2]))))
            out[idx + 3] = max(0, min(255, int(round(color[3] * 255.0))))

    return bytes(out)


def generate_app_icon(ico_path: Path, png_path: Path | None = None) -> None:
    """Generate a multi-resolution PNG-compressed Windows .ico file."""
    sizes = [16, 32, 48, 64, 128, 256]
    png_blobs = [_make_png(s, s, _render_icon_rgba(s)) for s in sizes]

    ico_path.parent.mkdir(parents=True, exist_ok=True)
    header = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries = bytearray()
    for s, blob in zip(sizes, png_blobs):
        dim = 0 if s >= 256 else s
        entries.extend(
            struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(blob), offset)
        )
        offset += len(blob)

    ico_path.write_bytes(header + bytes(entries) + b"".join(png_blobs))

    if png_path is not None:
        png_path.parent.mkdir(parents=True, exist_ok=True)
        png_path.write_bytes(png_blobs[-1])
