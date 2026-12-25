"""2D geometry helpers for OSM polygon cleanup, winding, offsets, and collisions."""

from __future__ import annotations

import math

from config import latlon_to_xy


def ring_to_xy(ring_latlon: list[list[float]]) -> list[tuple[float, float]]:
    pts = [latlon_to_xy(pt[0], pt[1]) for pt in ring_latlon]
    cleaned: list[tuple[float, float]] = []
    for pt in pts:
        if not cleaned or math.hypot(pt[0] - cleaned[-1][0], pt[1] - cleaned[-1][1]) > 0.05:
            cleaned.append(pt)
    if len(cleaned) >= 2 and math.hypot(cleaned[0][0] - cleaned[-1][0], cleaned[0][1] - cleaned[-1][1]) <= 0.05:
        cleaned.pop()
    return cleaned if len(cleaned) >= 3 else []


def signed_area(ring: list[tuple[float, float]]) -> float:
    n = len(ring)
    if n < 3:
        return 0.0
    total = 0.0
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        total += x1 * y2 - x2 * y1
    return 0.5 * total


def ensure_ccw(ring: list[tuple[float, float]]) -> list[tuple[float, float]]:
    return ring if signed_area(ring) >= 0 else list(reversed(ring))


def ensure_cw(ring: list[tuple[float, float]]) -> list[tuple[float, float]]:
    return ring if signed_area(ring) <= 0 else list(reversed(ring))


def polygon_centroid(ring: list[tuple[float, float]]) -> tuple[float, float]:
    a = signed_area(ring)
    if abs(a) < 1e-4:
        return (
            sum(p[0] for p in ring) / len(ring),
            sum(p[1] for p in ring) / len(ring),
        )
    cx = cy = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        cross = x1 * y2 - x2 * y1
        cx += (x1 + x2) * cross
        cy += (y1 + y2) * cross
    return cx / (6.0 * a), cy / (6.0 * a)


def ring_bbox(ring: list[tuple[float, float]]) -> tuple[float, float, float, float]:
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return min(xs), min(ys), max(xs), max(ys)


def point_in_ring(x: float, y: float, ring: list[tuple[float, float]]) -> bool:
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) + 1e-18) + xi):
            inside = not inside
        j = i
    return inside


def point_to_segment_dist(
    px: float, py: float, ax: float, ay: float, bx: float, by: float
) -> float:
    dx = bx - ax
    dy = by - ay
    len_sq = dx * dx + dy * dy
    if len_sq < 1e-12:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / len_sq))
    cx = ax + t * dx
    cy = ay + t * dy
    return math.hypot(px - cx, py - cy)


def point_to_ring_edge_dist(x: float, y: float, ring: list[tuple[float, float]]) -> float:
    best = float("inf")
    n = len(ring)
    for i in range(n):
        a = ring[i]
        b = ring[(i + 1) % n]
        d = point_to_segment_dist(x, y, a[0], a[1], b[0], b[1])
        if d < best:
            best = d
    return best


def offset_ring_inset(ring_ccw: list[tuple[float, float]], inset_m: float) -> list[tuple[float, float]]:
    """Compute a miter-clamped inward offset polygon for roof parapets / trims."""
    n = len(ring_ccw)
    if n < 3 or abs(inset_m) < 1e-4:
        return list(ring_ccw)

    out: list[tuple[float, float]] = []
    for i in range(n):
        p_prev = ring_ccw[(i - 1) % n]
        p_curr = ring_ccw[i]
        p_next = ring_ccw[(i + 1) % n]

        e1x, e1y = p_curr[0] - p_prev[0], p_curr[1] - p_prev[1]
        e2x, e2y = p_next[0] - p_curr[0], p_next[1] - p_curr[1]
        l1 = math.hypot(e1x, e1y)
        l2 = math.hypot(e2x, e2y)
        if l1 < 1e-6 or l2 < 1e-6:
            out.append(p_curr)
            continue

        # Left-hand inward normals for CCW polygon
        n1x, n1y = -e1y / l1, e1x / l1
        n2x, n2y = -e2y / l2, e2x / l2
        bx, by = n1x + n2x, n1y + n2y
        bl = math.hypot(bx, by)
        if bl < 1e-5:
            out.append((p_curr[0] + n1x * inset_m, p_curr[1] + n1y * inset_m))
            continue
        bx /= bl
        by /= bl
        denom = bx * n1x + by * n1y
        if abs(denom) < 0.35:
            scale = inset_m * 2.2 * (1.0 if denom >= 0 else -1.0)
        else:
            scale = max(-abs(inset_m) * 2.4, min(abs(inset_m) * 2.4, inset_m / denom))
        out.append((p_curr[0] + bx * scale, p_curr[1] + by * scale))

    # Reject inverted offsets for very narrow/tiny polygons
    if inset_m > 0 and signed_area(out) <= 0.15 * abs(signed_area(ring_ccw)):
        return []
    return out


def make_rectangle_at(cx: float, cy: float, w: float, d: float, angle: float = 0.0) -> list[tuple[float, float]]:
    ca, sa = math.cos(angle), math.sin(angle)
    hw, hd = w * 0.5, d * 0.5
    local = [(-hw, -hd), (hw, -hd), (hw, hd), (-hw, hd)]
    return [(cx + lx * ca - ly * sa, cy + lx * sa + ly * ca) for lx, ly in local]


def dominant_edge_angle(ring: list[tuple[float, float]]) -> float:
    best_len = 0.0
    best_ang = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        dx, dy = x2 - x1, y2 - y1
        seg_len = math.hypot(dx, dy)
        if seg_len > best_len:
            best_len = seg_len
            best_ang = math.atan2(dy, dx)
    return best_ang


def _clip_segment_to_rect(
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    rect: tuple[float, float, float, float],
) -> tuple[tuple[float, float], tuple[float, float]] | None:
    """Liang-Barsky segment clipping against axis-aligned rectangle."""
    xmin, ymin, xmax, ymax = rect
    dx = x1 - x0
    dy = y1 - y0
    p = (-dx, dx, -dy, dy)
    q = (x0 - xmin, xmax - x0, y0 - ymin, ymax - y0)
    u1, u2 = 0.0, 1.0
    for pi, qi in zip(p, q):
        if abs(pi) < 1e-12:
            if qi < 0.0:
                return None
        else:
            t = qi / pi
            if pi < 0.0:
                if t > u2:
                    return None
                if t > u1:
                    u1 = t
            else:
                if t < u1:
                    return None
                if t < u2:
                    u2 = t
    return ((x0 + u1 * dx, y0 + u1 * dy), (x0 + u2 * dx, y0 + u2 * dy))


def clip_polyline_to_rect(
    pts: list[tuple[float, float]],
    rect: tuple[float, float, float, float],
) -> list[list[tuple[float, float]]]:
    """Clip a polyline against a rectangle, returning 0+ continuous sub-polylines."""
    if len(pts) < 2:
        return []
    chains: list[list[tuple[float, float]]] = []
    current: list[tuple[float, float]] = []

    for i in range(len(pts) - 1):
        clipped = _clip_segment_to_rect(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], rect)
        if clipped is None:
            if len(current) >= 2:
                chains.append(current)
            current = []
            continue
        a, b = clipped
        if not current:
            current = [a, b]
        elif math.hypot(current[-1][0] - a[0], current[-1][1] - a[1]) < 0.05:
            current.append(b)
        else:
            if len(current) >= 2:
                chains.append(current)
            current = [a, b]

    if len(current) >= 2:
        chains.append(current)
    return chains
