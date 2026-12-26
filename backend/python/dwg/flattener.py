from __future__ import annotations

import bisect
import logging
import math
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

logging.getLogger("ezdxf").setLevel(logging.CRITICAL)

import ezdxf  # noqa: E402
from ezdxf.math import Matrix44, Vec3  # noqa: E402
from ezdxf.tools.text import plain_mtext  # noqa: E402


TEXT_SOURCES = {
    "TEXT",
    "MTEXT",
    "ATTRIB",
    "DIM_TEXT",
    "DIM_MTEXT",
    "ACAD_TABLE",
    "MLEADER",
}

RASTER_ENTITY_TYPES = {
    "IMAGE",
    "PDFUNDERLAY",
    "DWFUNDERLAY",
    "DGNUNDERLAY",
    "OLE2FRAME",
}

TITLE_BLOCK_CUES = ("kone", "drawing title", "drg no")

_REVCLOUD_LAYER_INCLUDE_RE = re.compile(
    r"rev|cloud|markup|comment|redline|chg|change", re.IGNORECASE
)
_REVCLOUD_LAYER_EXCLUDE_RE = re.compile(
    r"guiderail|guide.?rail|hatch|border|title|dim|shaft|wall|slab|bracket|cwt",
    re.IGNORECASE,
)


def _is_revcloud_lwpolyline(raw_points: Sequence[Sequence[float]], layer: str) -> bool:
    """Distinguish true AutoCAD REVCLOUD polylines from mechanical/structural bulged geometry."""
    signed_bulges = [
        float(point[4])
        for point in raw_points
        if len(point) > 4 and abs(float(point[4])) > 0.15
    ]
    if len(signed_bulges) < 6:
        return False
    layer_str = str(layer or "")
    if _REVCLOUD_LAYER_INCLUDE_RE.search(layer_str):
        return True
    if _REVCLOUD_LAYER_EXCLUDE_RE.search(layer_str):
        return False
    if len(signed_bulges) < 8:
        return False
    total_pts = max(1, len(raw_points))
    if (len(signed_bulges) / total_pts) < 0.70:
        return False
    pos_count = sum(1 for b in signed_bulges if b > 0)
    neg_count = len(signed_bulges) - pos_count
    return (max(pos_count, neg_count) / len(signed_bulges)) >= 0.80


@dataclass
class DwgTextAtom:
    text: str
    raw_text: str
    source: str
    x: float
    y: float
    nx: float
    ny: float
    height_norm: float
    rotation_deg: float
    layer: str
    block_path: str
    in_frame: bool
    occluded_by_wipeout: bool = False
    layout_name: Optional[str] = None


@dataclass
class DwgDimensionAtom:
    raw_text: str
    display_text: str
    measured_value: Optional[float]
    nx: float
    ny: float
    layer: str
    block_path: str


@dataclass
class DwgLineSeg:
    nx0: float
    ny0: float
    nx1: float
    ny1: float
    layer: str


@dataclass
class DwgInsertRef:
    name: str
    nx: float
    ny: float
    layer: str


@dataclass
class DwgRevCloudPoly:
    rect_norm: Tuple[float, float, float, float]
    layer: str


@dataclass
class FlattenedDwgSheet:
    dxf_path: str
    dwg_version: Optional[str]
    insunits: Optional[int]
    layout_names: List[str]
    frame_bbox: Tuple[float, float, float, float]
    frame_source: str
    text_atoms: List[DwgTextAtom]
    paper_space_texts: List[DwgTextAtom]
    lines: List[DwgLineSeg]
    dimensions: List[DwgDimensionAtom]
    insert_blocks: List[DwgInsertRef]
    revclouds: List[DwgRevCloudPoly]
    off_sheet_entity_count: int
    raster_underlay_count: int
    unresolved_xrefs: List[str]
    health_status: str
    health_warnings: List[str]


def _plain_mtext_safe(raw: str) -> str:
    if raw is None:
        return ""
    text = str(raw)
    if not text:
        return ""
    try:
        return plain_mtext(text)
    except Exception:
        return text


def clean_cad_text(raw: str) -> str:
    if raw is None:
        return ""
    text = str(raw)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"\\P", "\n", text)
    text = re.sub(r"%%[uUoO]", "", text)
    text = re.sub(r"%%%", "%", text)
    text = re.sub(r"%%[pP]", "±", text)
    text = re.sub(r"%%[dD]", "°", text)
    text = re.sub(r"%%[cC]", "Ø", text)

    cleaned_lines: List[str] = []
    for line in text.split("\n"):
        line = line.replace("\xa0", " ")
        line = re.sub(r"[ \t]+", " ", line).strip()
        if line:
            cleaned_lines.append(line)
    return "\n".join(cleaned_lines)


def _resolve_layer(entity: Any, parent_layer: str) -> str:
    layer = None
    try:
        if entity.dxf.hasattr("layer"):
            layer = entity.dxf.layer
    except Exception:
        layer = None
    if layer and str(layer) != "0":
        return str(layer)
    return parent_layer or "0"


def _is_layer_disabled(layer: str, off_frozen: Set[str]) -> bool:
    return (layer or "0").upper() in off_frozen


def _safe_matrix(entity: Any) -> Optional[Matrix44]:
    try:
        matrix = entity.matrix44()
        if matrix is None:
            return None
        return matrix
    except Exception:
        return None


def _is_xref_block(block_layout: Any) -> bool:
    if block_layout is None:
        return False
    if bool(getattr(block_layout, "is_xref", False)):
        return True
    block_entity = getattr(block_layout, "block", None)
    return bool(getattr(block_entity, "is_xref", False))


def _join_block_path(parent_path: str, block_name: str) -> str:
    if not block_name:
        return parent_path
    if not parent_path:
        return block_name
    return f"{parent_path}/{block_name}"


def _quantile(sorted_values: Sequence[float], quantile: float) -> float:
    if not sorted_values:
        return 0.0
    if len(sorted_values) == 1:
        return float(sorted_values[0])
    position = (len(sorted_values) - 1) * quantile
    lower = int(math.floor(position))
    upper = min(lower + 1, len(sorted_values) - 1)
    fraction = position - lower
    return float(
        sorted_values[lower] * (1.0 - fraction)
        + sorted_values[upper] * fraction
    )


def _percentile_bbox(
    points: Sequence[Tuple[float, float]],
) -> Optional[Tuple[float, float, float, float]]:
    if not points:
        return None
    xs = sorted(float(point[0]) for point in points)
    ys = sorted(float(point[1]) for point in points)
    if len(points) == 1:
        x0 = x1 = xs[0]
        y0 = y1 = ys[0]
    else:
        x0 = _quantile(xs, 0.02)
        x1 = _quantile(xs, 0.98)
        y0 = _quantile(ys, 0.02)
        y1 = _quantile(ys, 0.98)
    return (min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))


def _block_line_bbox(
    doc: Any,
    block_layout: Any,
    matrix: Matrix44,
    depth: int,
    parent_layer: str,
    off_frozen: Set[str],
) -> Optional[Tuple[float, float, float, float]]:
    if block_layout is None or depth > 8 or _is_xref_block(block_layout):
        return None
    xs: List[float] = []
    ys: List[float] = []

    def add_point(point: Any) -> None:
        transformed = matrix.transform(point)
        xs.append(float(transformed.x))
        ys.append(float(transformed.y))

    for entity in block_layout:
        try:
            entity_type = entity.dxftype()
        except Exception:
            continue
        layer = _resolve_layer(entity, parent_layer)
        if _is_layer_disabled(layer, off_frozen):
            continue

        if entity_type == "LINE":
            try:
                add_point(entity.dxf.start)
                add_point(entity.dxf.end)
            except Exception:
                continue
        elif entity_type == "LWPOLYLINE":
            try:
                for point in entity.get_points("xy"):
                    add_point(Vec3(float(point[0]), float(point[1]), 0.0))
            except Exception:
                continue
        elif entity_type == "POLYLINE":
            try:
                for point in entity.points():
                    add_point(point)
            except Exception:
                continue
        elif entity_type == "INSERT":
            child_matrix = _safe_matrix(entity)
            if child_matrix is None:
                continue
            try:
                name = str(entity.dxf.name)
            except Exception:
                continue
            child_block = doc.blocks.get(name)
            if child_block is None:
                continue
            combined = child_matrix @ matrix
            child_bbox = _block_line_bbox(
                doc, child_block, combined, depth + 1, layer, off_frozen
            )
            if child_bbox is not None:
                xs.extend((child_bbox[0], child_bbox[2]))
                ys.extend((child_bbox[1], child_bbox[3]))

    if not xs or not ys:
        return None
    return (min(xs), min(ys), max(xs), max(ys))


def _insert_text_probe_point(entity: Any) -> Optional[Any]:
    try:
        _, p1, p2 = entity.get_placement()
        return p2 if p2 is not None else p1
    except Exception:
        return None


def _probe_text_content(entity: Any) -> str:
    try:
        entity_type = entity.dxftype()
    except Exception:
        return ""
    if entity_type in ("TEXT", "ATTRIB"):
        raw = entity.dxf.get("text", "") or ""
        return clean_cad_text(raw)
    if entity_type == "MTEXT":
        try:
            raw = entity.plain_text()
        except Exception:
            raw = _plain_mtext_safe(entity.dxf.get("text", "") or "")
        return clean_cad_text(raw)
    return ""


def _collect_frame_probe(
    doc: Any,
    entities: Iterable[Any],
    matrix: Matrix44,
    depth: int,
    parent_layer: str,
    off_frozen: Set[str],
    points: List[Tuple[float, float]],
    texts: List[Tuple[str, float, float]],
    state: Dict[str, int],
    max_depth: int = 8,
    node_cap: int = 250_000,
) -> None:
    if depth > max_depth:
        return
    for entity in entities:
        if state["nodes"] >= node_cap:
            return
        state["nodes"] += 1
        try:
            entity_type = entity.dxftype()
        except Exception:
            continue
        layer = _resolve_layer(entity, parent_layer)
        if _is_layer_disabled(layer, off_frozen):
            continue

        def add_world(point: Any) -> Tuple[float, float]:
            transformed = matrix.transform(point)
            xy = (float(transformed.x), float(transformed.y))
            points.append(xy)
            return xy

        try:
            if entity_type == "LINE":
                add_world(entity.dxf.start)
                add_world(entity.dxf.end)
            elif entity_type == "LWPOLYLINE":
                for point in entity.get_points("xy"):
                    add_world(Vec3(float(point[0]), float(point[1]), 0.0))
            elif entity_type == "POLYLINE":
                for point in entity.points():
                    add_world(point)
            elif entity_type in ("CIRCLE", "ARC"):
                center = Vec3(entity.dxf.center)
                radius = float(entity.dxf.radius)
                if entity_type == "CIRCLE":
                    angles = (0.0, 90.0, 180.0, 270.0)
                else:
                    start = float(entity.dxf.start_angle)
                    end = float(entity.dxf.end_angle)
                    if end < start:
                        end += 360.0
                    angles = (
                        start,
                        start + (end - start) * 0.25,
                        start + (end - start) * 0.5,
                        start + (end - start) * 0.75,
                        end,
                    )
                for angle_deg in angles:
                    angle = math.radians(angle_deg)
                    local = Vec3(
                        center.x + radius * math.cos(angle),
                        center.y + radius * math.sin(angle),
                        center.z,
                    )
                    add_world(local)
            elif entity_type in ("TEXT", "ATTRIB"):
                placement = _insert_text_probe_point(entity)
                if placement is not None:
                    wx, wy = add_world(placement)
                    text = _probe_text_content(entity)
                    if text:
                        texts.append((text, wx, wy))
            elif entity_type == "MTEXT":
                try:
                    world = matrix.transform(entity.dxf.insert)
                except Exception:
                    continue
                wx, wy = float(world.x), float(world.y)
                points.append((wx, wy))
                text = _probe_text_content(entity)
                if text:
                    texts.append((text, wx, wy))
            elif entity_type == "INSERT":
                for attrib in getattr(entity, "attribs", []) or []:
                    try:
                        a_layer = _resolve_layer(attrib, layer)
                        if _is_layer_disabled(a_layer, off_frozen):
                            continue
                        placement = _insert_text_probe_point(attrib)
                        if placement is None:
                            continue
                        world = matrix.transform(placement)
                        wx, wy = float(world.x), float(world.y)
                        points.append((wx, wy))
                        text = _probe_text_content(attrib)
                        if text:
                            texts.append((text, wx, wy))
                    except Exception:
                        continue
                try:
                    name = str(entity.dxf.name)
                except Exception:
                    continue
                block = doc.blocks.get(name)
                if block is None or _is_xref_block(block):
                    continue
                child_matrix = _safe_matrix(entity)
                if child_matrix is None:
                    continue
                try:
                    combined = child_matrix @ matrix
                except Exception:
                    continue
                _collect_frame_probe(
                    doc,
                    block,
                    combined,
                    depth + 1,
                    layer,
                    off_frozen,
                    points,
                    texts,
                    state,
                    max_depth,
                    node_cap,
                )
            elif entity_type == "DIMENSION":
                try:
                    def_point = entity.dxf.get("defpoint", None)
                    if def_point is not None:
                        add_world(def_point)
                except Exception:
                    pass
                try:
                    geom_name = str(entity.dxf.get("geometry", "") or "")
                except Exception:
                    geom_name = ""
                block = doc.blocks.get(geom_name) if geom_name else None
                if block is not None and not _is_xref_block(block):
                    _collect_frame_probe(
                        doc,
                        block,
                        matrix,
                        depth + 1,
                        layer,
                        off_frozen,
                        points,
                        texts,
                        state,
                        max_depth,
                        node_cap,
                    )
            elif entity_type == "ACAD_TABLE":
                block_name = ""
                for attr_name in ("geometry", "block_name"):
                    try:
                        if entity.dxf.hasattr(attr_name):
                            val = entity.dxf.get(attr_name, None)
                            if val:
                                block_name = str(val)
                                break
                    except Exception:
                        continue
                block = doc.blocks.get(block_name) if block_name else None
                if block is not None and not _is_xref_block(block):
                    table_matrix = matrix
                    try:
                        insert = entity.dxf.get("insert", None)
                        if insert is not None:
                            table_matrix = Matrix44.translate(
                                float(insert.x), float(insert.y), float(insert.z)
                            ) @ matrix
                    except Exception:
                        table_matrix = matrix
                    _collect_frame_probe(
                        doc,
                        block,
                        table_matrix,
                        depth + 1,
                        layer,
                        off_frozen,
                        points,
                        texts,
                        state,
                        max_depth,
                        node_cap,
                    )
            elif entity_type in ("MULTILEADER", "MLEADER"):
                context = getattr(entity, "context", None)
                if context is None:
                    continue
                mtext = getattr(context, "mtext", None)
                raw = getattr(mtext, "default_content", None) if mtext else None
                if not raw:
                    try:
                        raw = entity.get_mtext_content()
                    except Exception:
                        raw = None
                text = clean_cad_text(_plain_mtext_safe(raw or ""))
                local_pos = getattr(mtext, "insert", None) if mtext else None
                if local_pos is None:
                    local_pos = getattr(context, "base_point", None)
                if local_pos is not None:
                    wx, wy = add_world(local_pos)
                    if text:
                        texts.append((text, wx, wy))
            elif entity_type == "WIPEOUT":
                for point in entity.boundary_path_wcs():
                    add_world(point)
            elif entity_type in RASTER_ENTITY_TYPES:
                try:
                    insert = entity.dxf.get("insert", None)
                    if insert is not None:
                        add_world(insert)
                except Exception:
                    pass
        except Exception:
            continue


def _axis_aligned_rect_bbox(
    points: Sequence[Tuple[float, float]],
) -> Optional[Tuple[float, float, float, float]]:
    if len(points) != 4:
        return None
    xs = [float(point[0]) for point in points]
    ys = [float(point[1]) for point in points]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    if max_x - min_x <= 0.0 or max_y - min_y <= 0.0:
        return None
    tolerance = max(1e-6, 1e-6 * max(1.0, abs(min_x), abs(max_x), abs(min_y), abs(max_y)))
    corners = set()
    for x, y in points:
        if not (
            (abs(x - min_x) <= tolerance or abs(x - max_x) <= tolerance)
            and (abs(y - min_y) <= tolerance or abs(y - max_y) <= tolerance)
        ):
            return None
        x_side = "min" if abs(x - min_x) <= tolerance else "max"
        y_side = "min" if abs(y - min_y) <= tolerance else "max"
        corners.add((x_side, y_side))
    if len(corners) != 4:
        return None
    return (min_x, min_y, max_x, max_y)


def _collect_rect_candidates(
    msp: Any, off_frozen: Set[str]
) -> List[Tuple[float, float, float, float]]:
    candidates: List[Tuple[float, float, float, float]] = []
    horizontal_spans: Dict[Tuple[float, float], List[float]] = {}
    vertical_segments: List[Tuple[float, float, float]] = []

    for entity in msp:
        try:
            entity_type = entity.dxftype()
        except Exception:
            continue
        layer = _resolve_layer(entity, "0")
        if _is_layer_disabled(layer, off_frozen):
            continue

        if entity_type == "LWPOLYLINE":
            try:
                raw_points = [
                    (float(point[0]), float(point[1]))
                    for point in entity.get_points("xy")
                ]
                is_closed = bool(getattr(entity, "closed", False))
                is_geometrically_closed = is_closed
                if (
                    len(raw_points) == 5
                    and abs(raw_points[0][0] - raw_points[-1][0]) <= 1e-6
                    and abs(raw_points[0][1] - raw_points[-1][1]) <= 1e-6
                ):
                    raw_points = raw_points[:4]
                    is_geometrically_closed = True
                if len(raw_points) == 4 and is_geometrically_closed:
                    rect = _axis_aligned_rect_bbox(raw_points)
                    if rect is not None:
                        candidates.append(rect)
            except Exception:
                continue
        elif entity_type == "LINE":
            try:
                start = entity.dxf.start
                end = entity.dxf.end
                x0, y0 = float(start.x), float(start.y)
                x1, y1 = float(end.x), float(end.y)
                tolerance = max(
                    1e-6,
                    1e-6 * max(1.0, abs(x0), abs(x1), abs(y0), abs(y1)),
                )
                if abs(y0 - y1) <= tolerance and abs(x1 - x0) > tolerance:
                    min_x, max_x = sorted((x0, x1))
                    y = (y0 + y1) * 0.5
                    key = (round(min_x, 4), round(max_x, 4))
                    horizontal_spans.setdefault(key, []).append(y)
                elif abs(x0 - x1) <= tolerance and abs(y1 - y0) > tolerance:
                    min_y, max_y = sorted((y0, y1))
                    x = (x0 + x1) * 0.5
                    vertical_segments.append((x, min_y, max_y))
            except Exception:
                continue

    if len(horizontal_spans) >= 1 and vertical_segments:
        vertical_segments.sort(key=lambda seg: seg[0])
        vert_xs = [seg[0] for seg in vertical_segments]

        def _has_vertical_cover(target_x: float, y0: float, y1: float, tol: float) -> bool:
            lo = bisect.bisect_left(vert_xs, target_x - tol)
            hi = bisect.bisect_right(vert_xs, target_x + tol)
            for idx in range(lo, hi):
                _, seg_y0, seg_y1 = vertical_segments[idx]
                if seg_y0 <= y0 + tol and seg_y1 >= y1 - tol:
                    return True
            return False

        for (min_x, max_x), y_values in horizontal_spans.items():
            if max_x <= min_x:
                continue
            sorted_y = sorted(y_values)
            distinct_y: List[float] = []
            for y_value in sorted_y:
                if not distinct_y or abs(y_value - distinct_y[-1]) > 1e-4:
                    distinct_y.append(y_value)
            if len(distinct_y) < 2:
                continue
            y0 = distinct_y[0]
            y1 = distinct_y[-1]
            tolerance = max(1e-4, 1e-5 * max(1.0, abs(min_x), abs(max_x), abs(y0), abs(y1)))
            if _has_vertical_cover(min_x, y0, y1, tolerance) and _has_vertical_cover(
                max_x, y0, y1, tolerance
            ):
                candidates.append((min_x, y0, max_x, y1))
    return candidates


def detect_sheet_frame(
    doc: Any, msp: Any
) -> Tuple[Tuple[float, float, float, float], str]:
    off_frozen = {
        str(layer.dxf.name).upper()
        for layer in doc.layers
        if layer.is_off() or layer.is_frozen()
    }

    # Priority 1: explicit Border / Border1_* / Revision_Border block insert
    best_border: Optional[Tuple[float, float, float, float]] = None
    best_border_name = "Border"
    best_border_area = -1.0
    for entity in msp:
        try:
            if entity.dxftype() != "INSERT":
                continue
            name = str(entity.dxf.name)
        except Exception:
            continue
        lower_name = name.lower()
        if not (
            lower_name == "border"
            or lower_name.startswith("border1_")
            or "revision_border" in lower_name
        ):
            continue
        block = doc.blocks.get(name)
        if block is None or _is_xref_block(block):
            continue
        matrix = _safe_matrix(entity)
        if matrix is None:
            continue
        try:
            insert_layer = _resolve_layer(entity, "0")
            if _is_layer_disabled(insert_layer, off_frozen):
                continue
            bbox = _block_line_bbox(
                doc, block, matrix, 0, insert_layer, off_frozen
            )
        except Exception:
            bbox = None
        if bbox is None:
            continue
        width = bbox[2] - bbox[0]
        height = bbox[3] - bbox[1]
        if width <= 100.0 or height <= 100.0:
            continue
        area = width * height
        if area > best_border_area:
            best_border_area = area
            best_border = bbox
            best_border_name = name

    if best_border is not None:
        return best_border, f"BLOCK:{best_border_name}"

    # Priority 2 and 3 share the visible probe data.
    points: List[Tuple[float, float]] = []
    texts: List[Tuple[str, float, float]] = []
    _collect_frame_probe(
        doc,
        msp,
        Matrix44(),
        0,
        "0",
        off_frozen,
        points,
        texts,
        {"nodes": 0},
    )

    trimmed = _percentile_bbox(points)
    if trimmed is not None:
        trimmed_area = max(
            1e-9,
            (trimmed[2] - trimmed[0]) * (trimmed[3] - trimmed[1]),
        )
    else:
        trimmed_area = 0.0

    best_rect: Optional[Tuple[float, float, float, float]] = None
    best_rect_area = -1.0
    if trimmed_area > 0.0:
        for rect in _collect_rect_candidates(msp, off_frozen):
            x0, y0, x1, y1 = rect
            width = x1 - x0
            height = y1 - y0
            if width <= 0.0 or height <= 0.0:
                continue
            ratio = width / height
            if not (1.15 <= ratio <= 1.85):
                continue
            area = width * height
            if area < 0.25 * trimmed_area:
                continue
            has_cue = False
            for text, tx, ty in texts:
                if not (x0 <= tx <= x1 and y0 <= ty <= y1):
                    continue
                lowered = text.lower()
                if any(cue in lowered for cue in TITLE_BLOCK_CUES):
                    has_cue = True
                    break
            if not has_cue:
                continue
            if area > best_rect_area:
                best_rect_area = area
                best_rect = rect
    if best_rect is not None:
        return best_rect, "OUTER_RECT"

    if trimmed is not None:
        return trimmed, "BORDER_FALLBACK"
    return (0.0, 0.0, 1000.0, 700.0), "BORDER_FALLBACK"


def _collect_unresolved_xrefs(doc: Any, dxf_path: Path) -> List[str]:
    unresolved: List[str] = []
    base_dir = dxf_path.resolve().parent
    for block_layout in doc.blocks:
        if not _is_xref_block(block_layout):
            continue
        block_entity = getattr(block_layout, "block", None)
        name = str(getattr(block_layout, "name", "") or "")
        xref_path = ""
        try:
            xref_path = str(block_entity.dxf.get("xref_path", "") or "")
        except Exception:
            xref_path = ""
        raw = xref_path.strip()
        resolved = False
        if (
            raw
            and "/" not in raw
            and "\\" not in raw
            and ":" not in raw
            and ".." not in raw
            and Path(raw).name == raw
        ):
            try:
                candidate = (base_dir / raw).resolve()
                if candidate.is_relative_to(base_dir):
                    resolved = candidate.is_file()
            except Exception:
                resolved = False
        if not resolved:
            safe_basename = Path(raw.replace("\\", "/")).name if raw else ""
            unresolved.append(name or safe_basename or "<unnamed-xref>")
    return unresolved


def _clip_segment(
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    clip: Tuple[float, float, float, float],
) -> Optional[Tuple[float, float, float, float]]:
    xmin, ymin, xmax, ymax = clip
    dx = x1 - x0
    dy = y1 - y0
    t0 = 0.0
    t1 = 1.0
    for p, q in (
        (-dx, x0 - xmin),
        (dx, xmax - x0),
        (-dy, y0 - ymin),
        (dy, ymax - y0),
    ):
        if abs(p) < 1e-12:
            if q < 0.0:
                return None
            continue
        ratio = q / p
        if p < 0.0:
            if ratio > t1:
                return None
            if ratio > t0:
                t0 = ratio
        else:
            if ratio < t0:
                return None
            if ratio < t1:
                t1 = ratio
    if t1 < t0:
        return None
    return (
        x0 + t0 * dx,
        y0 + t0 * dy,
        x0 + t1 * dx,
        y0 + t1 * dy,
    )


def _safe_dimension_length_factor(entity: Any) -> float:
    candidates: List[Any] = []
    try:
        override = entity.override()
        if override is not None:
            getter = getattr(override, "get", None)
            if callable(getter):
                candidates.append(getter("dimlfac"))
            attribs = getattr(override, "dimstyle_attribs", None)
            if isinstance(attribs, dict):
                candidates.append(attribs.get("dimlfac"))
    except Exception:
        pass
    try:
        style_name = entity.dxf.get("dimstyle", None)
        doc = getattr(entity, "doc", None)
        if style_name and doc is not None:
            style = doc.dimstyles.get(style_name)
            if style is not None:
                candidates.append(style.dxf.get("dimlfac", None))
    except Exception:
        pass
    for raw in candidates:
        if raw is None:
            continue
        try:
            factor = float(raw)
        except Exception:
            continue
        if math.isfinite(factor) and factor > 0.0:
            return factor
    return 1.0


def _safe_dimension_measurement(entity: Any) -> Optional[float]:
    try:
        measurement = entity.get_measurement()
    except Exception:
        return None
    if measurement is None:
        return None
    try:
        dxf_attribs = getattr(entity, "dxf", None)
        if dxf_attribs is not None and dxf_attribs.hasattr("dimtype"):
            dimtype_raw = int(dxf_attribs.get("dimtype", 0) or 0)
        else:
            dimtype_raw = int(getattr(entity, "dimtype", 0) or 0)
    except Exception:
        dimtype_raw = 0
    dimtype_base = dimtype_raw & 7
    try:
        if dimtype_base == 6 and isinstance(measurement, Vec3):
            value = (
                abs(float(measurement.x))
                if (dimtype_raw & 64) != 0
                else abs(float(measurement.y))
            )
        elif isinstance(measurement, Vec3):
            value = float(measurement.magnitude)
        elif hasattr(measurement, "magnitude"):
            value = float(measurement.magnitude)
        else:
            value = float(measurement)
    except Exception:
        return None
    if not math.isfinite(value):
        return None
    if dimtype_base not in (2, 5):
        factor = _safe_dimension_length_factor(entity)
        if factor != 1.0:
            value *= factor
        if not math.isfinite(value):
            return None
    return value


def _format_measurement(value: Optional[float]) -> str:
    if value is None:
        return ""
    if abs(value - round(value)) < 1e-6:
        return str(int(round(value)))
    return f"{value:.4f}".rstrip("0").rstrip(".")


def _find_dimension_geometry_text(
    doc: Any,
    geometry_block: Any,
    matrix: Matrix44,
    off_frozen: Set[str],
    depth: int = 0,
) -> Tuple[str, Optional[float], Optional[float]]:
    if geometry_block is None or depth > 4:
        return "", None, None
    for entity in geometry_block:
        try:
            entity_type = entity.dxftype()
        except Exception:
            continue
        layer = _resolve_layer(entity, "0")
        if _is_layer_disabled(layer, off_frozen):
            continue
        if entity_type in ("TEXT", "ATTRIB"):
            text = _probe_text_content(entity)
            placement = _insert_text_probe_point(entity)
            if not text:
                continue
            world = matrix.transform(placement) if placement is not None else None
            return (
                text,
                float(world.x) if world is not None else None,
                float(world.y) if world is not None else None,
            )
        if entity_type == "MTEXT":
            text = _probe_text_content(entity)
            if not text:
                continue
            try:
                world = matrix.transform(entity.dxf.insert)
            except Exception:
                world = None
            return (
                text,
                float(world.x) if world is not None else None,
                float(world.y) if world is not None else None,
            )
        if entity_type == "INSERT":
            try:
                name = str(entity.dxf.name)
            except Exception:
                continue
            block = doc.blocks.get(name)
            if block is None or _is_xref_block(block):
                continue
            child_matrix = _safe_matrix(entity)
            if child_matrix is None:
                continue
            try:
                combined = child_matrix @ matrix
            except Exception:
                continue
            text, wx, wy = _find_dimension_geometry_text(
                doc, block, combined, off_frozen, depth + 1
            )
            if text:
                return text, wx, wy
    return "", None, None


def _mleader_position(entity: Any) -> Tuple[Any, Any, Any]:
    context = getattr(entity, "context", None)
    if context is None:
        return None, None, None
    mtext = getattr(context, "mtext", None)
    raw = getattr(mtext, "default_content", None) if mtext else None
    if not raw:
        try:
            raw = entity.get_mtext_content()
        except Exception:
            raw = None
    local_pos = getattr(mtext, "insert", None) if mtext else None
    if local_pos is None:
        local_pos = getattr(context, "base_point", None)
    if local_pos is None:
        for leader in getattr(context, "leaders", []) or []:
            point = getattr(leader, "last_leader_point", None)
            if point is not None:
                local_pos = point
                break
            for line in getattr(leader, "lines", []) or []:
                vertices = getattr(line, "vertices", None)
                if vertices:
                    local_pos = vertices[0]
                    break
            if local_pos is not None:
                break
    rotation = 0.0
    if mtext is not None:
        rotation = math.degrees(float(getattr(mtext, "rotation", 0.0) or 0.0))
    height = float(getattr(context, "char_height", 2.5) or 2.5)
    return raw, local_pos, (rotation, height)


def flatten_dxf_sheet(
    dxf_path: Path,
    max_depth: int = 8,
    node_cap: int = 250_000,
    *,
    layout_name: Optional[str] = None,
    doc: Optional[Any] = None,
    msp_cache: Optional[Any] = None,
) -> FlattenedDwgSheet:
    path = Path(dxf_path)
    if doc is None:
        doc = ezdxf.readfile(str(path))
    if layout_name:
        if layout_name in doc.layouts:
            return flatten_dxf_doc_layout(
                doc,
                path,
                layout_name,
                msp_cache=msp_cache,
                max_depth=max_depth,
                node_cap=node_cap,
            )
    msp = doc.modelspace()

    try:
        off_frozen = {
            str(layer.dxf.name).upper()
            for layer in doc.layers
            if layer.is_off() or layer.is_frozen()
        }
    except Exception:
        off_frozen = set()

    unresolved_xrefs = _collect_unresolved_xrefs(doc, path)

    layout_names: List[str] = []
    paper_layouts: List[Any] = []
    for layout in doc.layouts:
        try:
            if layout.name != "Model" and len(layout) > 0:
                layout_names.append(str(layout.name))
                paper_layouts.append(layout)
        except Exception:
            continue

    frame_bbox, frame_source = detect_sheet_frame(doc, msp)
    fx0, fy0, fx1, fy1 = frame_bbox
    fw = max(fx1 - fx0, 1e-9)
    fh = max(fy1 - fy0, 1e-9)
    clip = (
        fx0 - 0.02 * fw,
        fy0 - 0.02 * fh,
        fx1 + 0.02 * fw,
        fy1 + 0.02 * fh,
    )

    text_atoms: List[DwgTextAtom] = []
    paper_space_texts: List[DwgTextAtom] = []
    lines: List[DwgLineSeg] = []
    dimensions: List[DwgDimensionAtom] = []
    insert_blocks: List[DwgInsertRef] = []
    revclouds: List[DwgRevCloudPoly] = []
    wipeout_records: List[Tuple[int, Tuple[float, float, float, float]]] = []

    off_sheet_entity_count = 0
    raster_underlay_count = 0
    visited_nodes = 0
    max_depth_exceeded = False
    node_cap_reached = False

    max_depth_limit = max(0, int(max_depth))
    node_cap_limit = max(0, int(node_cap))

    def in_clip(x: float, y: float) -> bool:
        return clip[0] <= x <= clip[2] and clip[1] <= y <= clip[3]

    def normalize_point(x: float, y: float) -> Tuple[float, float]:
        return ((x - fx0) / fw, (fy1 - y) / fh)

    def world_rotation_deg(matrix: Matrix44, local_deg: float) -> float:
        try:
            angle = math.radians(float(local_deg))
            direction = matrix.transform_direction(
                Vec3(math.cos(angle), math.sin(angle), 0.0)
            )
            if direction.magnitude < 1e-12:
                return 0.0
            return math.degrees(math.atan2(direction.y, direction.x)) % 360.0
        except Exception:
            return float(local_deg) % 360.0

    def world_text_height(matrix: Matrix44, height: float) -> float:
        try:
            direction = matrix.transform_direction(Vec3(0.0, float(height), 0.0))
            value = float(direction.magnitude)
            if math.isfinite(value):
                return value
        except Exception:
            pass
        try:
            return abs(float(height))
        except Exception:
            return 0.0

    def source_for(base_source: str, mode: Optional[str]) -> str:
        if mode == "ACAD_TABLE":
            return "ACAD_TABLE"
        if mode == "DIM":
            return "DIM_MTEXT" if base_source == "MTEXT" else "DIM_TEXT"
        if base_source in TEXT_SOURCES:
            return base_source
        return base_source

    def add_text_atom(
        raw_text: str,
        text: str,
        base_source: str,
        matrix: Matrix44,
        local_point: Any,
        local_height: float,
        local_rotation: float,
        layer: str,
        block_path: str,
        paper_layout: Optional[str],
        source_mode: Optional[str],
    ) -> None:
        nonlocal off_sheet_entity_count
        if not text or local_point is None:
            return
        try:
            world = matrix.transform(local_point)
            wx, wy = float(world.x), float(world.y)
        except Exception:
            return
        nx, ny = normalize_point(wx, wy)
        inside = in_clip(wx, wy)
        if paper_layout is None and not inside:
            off_sheet_entity_count += 1
        height_world = world_text_height(matrix, local_height)
        rotation = world_rotation_deg(matrix, local_rotation)
        atom = DwgTextAtom(
            text=text,
            raw_text=raw_text,
            source=source_for(base_source, source_mode),
            x=wx,
            y=wy,
            nx=nx,
            ny=ny,
            height_norm=height_world / fh,
            rotation_deg=rotation,
            layer=layer,
            block_path=block_path,
            in_frame=inside,
            occluded_by_wipeout=False,
            layout_name=paper_layout,
        )
        if paper_layout is not None:
            paper_space_texts.append(atom)
        else:
            text_atoms.append(atom)

    def emit_segment(
        x0: float,
        y0: float,
        x1: float,
        y1: float,
        layer: str,
    ) -> bool:
        clipped = _clip_segment(x0, y0, x1, y1, clip)
        if clipped is None:
            return False
        nx0, ny0 = normalize_point(clipped[0], clipped[1])
        nx1, ny1 = normalize_point(clipped[2], clipped[3])
        lines.append(DwgLineSeg(nx0, ny0, nx1, ny1, layer))
        return True

    def walk(
        entities: Iterable[Any],
        matrix: Matrix44,
        depth: int,
        parent_layer: str,
        block_path: str,
        paper_layout: Optional[str],
        source_mode: Optional[str],
    ) -> None:
        nonlocal off_sheet_entity_count, raster_underlay_count
        nonlocal visited_nodes, max_depth_exceeded, node_cap_reached
        if depth > max_depth_limit:
            max_depth_exceeded = True
            return
        is_paper = paper_layout is not None
        for entity in entities:
            if visited_nodes >= node_cap_limit:
                node_cap_reached = True
                return
            visited_nodes += 1
            try:
                entity_type = entity.dxftype()
            except Exception:
                continue
            layer = _resolve_layer(entity, parent_layer)
            if _is_layer_disabled(layer, off_frozen):
                continue

            if entity_type in ("TEXT", "ATTRIB"):
                try:
                    raw = entity.dxf.get("text", "") or ""
                    text = clean_cad_text(raw)
                    _, p1, p2 = entity.get_placement()
                    placement = p2 if p2 is not None else p1
                    height = float(entity.dxf.get("height", 2.5) or 2.5)
                    rotation = float(entity.dxf.get("rotation", 0.0) or 0.0)
                except Exception:
                    continue
                base_source = "ATTRIB" if entity_type == "ATTRIB" else "TEXT"
                add_text_atom(
                    raw_text=str(raw),
                    text=text,
                    base_source=base_source,
                    matrix=matrix,
                    local_point=placement,
                    local_height=height,
                    local_rotation=rotation,
                    layer=layer,
                    block_path=block_path,
                    paper_layout=paper_layout,
                    source_mode=source_mode,
                )
                continue

            if entity_type == "MTEXT":
                try:
                    raw = entity.dxf.get("text", "") or ""
                    try:
                        plain = entity.plain_text()
                    except Exception:
                        plain = _plain_mtext_safe(raw)
                    text = clean_cad_text(plain)
                    placement = entity.dxf.insert
                    height = float(entity.dxf.get("char_height", 2.5) or 2.5)
                    try:
                        rotation = float(entity.get_rotation())
                    except Exception:
                        rotation = float(entity.dxf.get("rotation", 0.0) or 0.0)
                except Exception:
                    continue
                add_text_atom(
                    raw_text=str(raw),
                    text=text,
                    base_source="MTEXT",
                    matrix=matrix,
                    local_point=placement,
                    local_height=height,
                    local_rotation=rotation,
                    layer=layer,
                    block_path=block_path,
                    paper_layout=paper_layout,
                    source_mode=source_mode,
                )
                continue

            if entity_type == "INSERT":
                try:
                    name = str(entity.dxf.name)
                except Exception:
                    continue
                if not is_paper:
                    try:
                        insertion = matrix.transform(entity.dxf.insert)
                        wx, wy = float(insertion.x), float(insertion.y)
                        if in_clip(wx, wy):
                            nx, ny = normalize_point(wx, wy)
                            insert_blocks.append(
                                DwgInsertRef(
                                    name=name,
                                    nx=nx,
                                    ny=ny,
                                    layer=layer,
                                )
                            )
                    except Exception:
                        pass
                for attrib in getattr(entity, "attribs", []) or []:
                    try:
                        attrib_layer = _resolve_layer(attrib, layer)
                        if _is_layer_disabled(attrib_layer, off_frozen):
                            continue
                        raw = attrib.dxf.get("text", "") or ""
                        text = clean_cad_text(raw)
                        _, p1, p2 = attrib.get_placement()
                        placement = p2 if p2 is not None else p1
                        height = float(attrib.dxf.get("height", 2.5) or 2.5)
                        rotation = float(attrib.dxf.get("rotation", 0.0) or 0.0)
                    except Exception:
                        continue
                    add_text_atom(
                        raw_text=str(raw),
                        text=text,
                        base_source="ATTRIB",
                        matrix=matrix,
                        local_point=placement,
                        local_height=height,
                        local_rotation=rotation,
                        layer=attrib_layer,
                        block_path=_join_block_path(block_path, name),
                        paper_layout=paper_layout,
                        source_mode=source_mode,
                    )
                child_block = doc.blocks.get(name)
                if child_block is None or _is_xref_block(child_block):
                    continue
                child_matrix = _safe_matrix(entity)
                if child_matrix is None:
                    continue
                try:
                    combined = child_matrix @ matrix
                except Exception:
                    continue
                walk(
                    child_block,
                    combined,
                    depth + 1,
                    layer,
                    _join_block_path(block_path, name),
                    paper_layout,
                    source_mode,
                )
                continue

            if entity_type == "DIMENSION":
                raw_text = ""
                try:
                    raw_text = str(entity.dxf.get("text", "") or "").strip()
                except Exception:
                    raw_text = ""
                measured = _safe_dimension_measurement(entity)
                geom_name = ""
                try:
                    geom_name = str(entity.dxf.get("geometry", "") or "")
                except Exception:
                    geom_name = ""
                geometry_block = doc.blocks.get(geom_name) if geom_name else None
                display_text = ""
                world_point: Optional[Any] = None
                if geometry_block is not None and not _is_xref_block(geometry_block):
                    display_text, wx, wy = _find_dimension_geometry_text(
                        doc, geometry_block, matrix, off_frozen
                    )
                    if wx is not None and wy is not None:
                        world_point = (wx, wy)
                if not display_text:
                    if raw_text and raw_text != "<>":
                        display_text = clean_cad_text(
                            _plain_mtext_safe(
                                raw_text.replace("<>", _format_measurement(measured))
                            )
                        )
                    else:
                        display_text = _format_measurement(measured)
                if world_point is None:
                    for attr_name in ("defpoint", "text_midpoint", "insert"):
                        try:
                            candidate = entity.dxf.get(attr_name, None)
                        except Exception:
                            candidate = None
                        if candidate is not None:
                            try:
                                transformed = matrix.transform(candidate)
                                world_point = (
                                    float(transformed.x),
                                    float(transformed.y),
                                )
                                break
                            except Exception:
                                continue
                if not is_paper and world_point is not None:
                    wx, wy = float(world_point[0]), float(world_point[1])
                    nx, ny = normalize_point(wx, wy)
                    if in_clip(wx, wy):
                        dimensions.append(
                            DwgDimensionAtom(
                                raw_text=raw_text,
                                display_text=display_text,
                                measured_value=measured,
                                nx=nx,
                                ny=ny,
                                layer=layer,
                                block_path=block_path,
                            )
                        )
                    else:
                        off_sheet_entity_count += 1
                if geometry_block is not None and not _is_xref_block(geometry_block):
                    walk(
                        geometry_block,
                        matrix,
                        depth + 1,
                        layer,
                        _join_block_path(block_path, geom_name),
                        paper_layout,
                        "DIM",
                    )
                continue

            if entity_type == "ACAD_TABLE":
                block_name = ""
                for attr_name in ("geometry", "block_name"):
                    try:
                        if entity.dxf.hasattr(attr_name):
                            val = entity.dxf.get(attr_name, None)
                            if val:
                                block_name = str(val)
                                break
                    except Exception:
                        continue
                table_block = doc.blocks.get(block_name) if block_name else None
                if table_block is not None and not _is_xref_block(table_block):
                    table_matrix = matrix
                    try:
                        insert = entity.dxf.get("insert", None)
                        if insert is not None:
                            table_matrix = Matrix44.translate(
                                float(insert.x), float(insert.y), float(insert.z)
                            ) @ matrix
                    except Exception:
                        table_matrix = matrix
                    walk(
                        table_block,
                        table_matrix,
                        depth + 1,
                        layer,
                        _join_block_path(block_path, block_name),
                        paper_layout,
                        "ACAD_TABLE",
                    )
                continue

            if entity_type in ("MULTILEADER", "MLEADER"):
                raw, local_pos, extra = _mleader_position(entity)
                if not raw:
                    continue
                rotation, height = extra if extra is not None else (0.0, 2.5)
                add_text_atom(
                    raw_text=str(raw),
                    text=clean_cad_text(_plain_mtext_safe(raw)),
                    base_source="MLEADER",
                    matrix=matrix,
                    local_point=local_pos,
                    local_height=height,
                    local_rotation=rotation,
                    layer=layer,
                    block_path=block_path,
                    paper_layout=paper_layout,
                    source_mode=source_mode,
                )
                continue

            if is_paper:
                continue

            if entity_type == "LINE":
                try:
                    start = matrix.transform(entity.dxf.start)
                    end = matrix.transform(entity.dxf.end)
                    emitted = emit_segment(
                        float(start.x),
                        float(start.y),
                        float(end.x),
                        float(end.y),
                        layer,
                    )
                except Exception:
                    emitted = False
                if not emitted:
                    off_sheet_entity_count += 1
                continue

            if entity_type == "LWPOLYLINE":
                try:
                    raw_points = list(entity.get_points("xyseb"))
                except Exception:
                    continue
                transformed: List[Tuple[float, float]] = []
                try:
                    for point in raw_points:
                        world = matrix.transform(
                            Vec3(float(point[0]), float(point[1]), 0.0)
                        )
                        transformed.append((float(world.x), float(world.y)))
                except Exception:
                    continue
                if not transformed:
                    continue
                try:
                    is_closed = bool(getattr(entity, "closed", False))
                except Exception:
                    is_closed = False
                segment_pairs: List[Tuple[Tuple[float, float], Tuple[float, float]]] = []
                for index in range(len(transformed) - 1):
                    segment_pairs.append((transformed[index], transformed[index + 1]))
                if is_closed and len(transformed) >= 2:
                    if (
                        len(transformed) == 2
                        or transformed[0] != transformed[-1]
                    ):
                        segment_pairs.append((transformed[-1], transformed[0]))
                any_emitted = False
                for p0, p1 in segment_pairs:
                    if emit_segment(p0[0], p0[1], p1[0], p1[1], layer):
                        any_emitted = True
                if not any_emitted and segment_pairs:
                    off_sheet_entity_count += 1
                if _is_revcloud_lwpolyline(raw_points, layer) and transformed:
                    xs = [point[0] for point in transformed]
                    ys = [point[1] for point in transformed]
                    min_x, max_x = min(xs), max(xs)
                    min_y, max_y = min(ys), max(ys)
                    if (
                        clip[0] <= min_x
                        and max_x <= clip[2]
                        and clip[1] <= min_y
                        and max_y <= clip[3]
                    ):
                        nx0, ny0 = normalize_point(min_x, max_y)
                        nx1, ny1 = normalize_point(max_x, min_y)
                        revclouds.append(
                            DwgRevCloudPoly(
                                rect_norm=(min(nx0, nx1), min(ny0, ny1), max(nx0, nx1), max(ny0, ny1)),
                                layer=layer,
                            )
                        )
                continue

            if entity_type == "POLYLINE":
                try:
                    transformed = []
                    for point in entity.points():
                        world = matrix.transform(point)
                        transformed.append((float(world.x), float(world.y)))
                except Exception:
                    continue
                if not transformed:
                    continue
                try:
                    is_closed = bool(getattr(entity, "is_closed", False))
                except Exception:
                    is_closed = False
                segment_pairs = [
                    (transformed[index], transformed[index + 1])
                    for index in range(len(transformed) - 1)
                ]
                if is_closed and len(transformed) >= 2 and transformed[0] != transformed[-1]:
                    segment_pairs.append((transformed[-1], transformed[0]))
                any_emitted = False
                for p0, p1 in segment_pairs:
                    if emit_segment(p0[0], p0[1], p1[0], p1[1], layer):
                        any_emitted = True
                if not any_emitted and segment_pairs:
                    off_sheet_entity_count += 1
                continue

            if entity_type in ("CIRCLE", "ARC"):
                try:
                    center = Vec3(entity.dxf.center)
                    radius = float(entity.dxf.radius)
                    center_world = matrix.transform(center)
                    cx, cy = float(center_world.x), float(center_world.y)
                    rx_vec = matrix.transform(Vec3(center.x + radius, center.y, center.z)) - center_world
                    ry_vec = matrix.transform(Vec3(center.x, center.y + radius, center.z)) - center_world
                    r_world = max(
                        math.hypot(float(rx_vec.x), float(rx_vec.y)),
                        math.hypot(float(ry_vec.x), float(ry_vec.y)),
                    )
                except Exception:
                    continue
                if not math.isfinite(radius) or radius <= 0.0 or not math.isfinite(r_world) or r_world <= 0.0:
                    continue
                if (
                    cx + r_world < clip[0]
                    or cx - r_world > clip[2]
                    or cy + r_world < clip[1]
                    or cy - r_world > clip[3]
                ):
                    off_sheet_entity_count += 1
                    continue
                if entity_type == "CIRCLE":
                    start_angle = 0.0
                    sweep = 360.0
                    segments = 12
                else:
                    start_angle = float(entity.dxf.start_angle)
                    end_angle = float(entity.dxf.end_angle)
                    if end_angle <= start_angle:
                        end_angle += 360.0
                    sweep = end_angle - start_angle
                    segments = 8
                sample_points: List[Tuple[float, float]] = []
                for index in range(segments + 1):
                    angle_deg = start_angle + sweep * (index / segments)
                    angle = math.radians(angle_deg)
                    local_point = Vec3(
                        center.x + radius * math.cos(angle),
                        center.y + radius * math.sin(angle),
                        center.z,
                    )
                    try:
                        world = matrix.transform(local_point)
                    except Exception:
                        continue
                    sample_points.append((float(world.x), float(world.y)))
                any_emitted = False
                for index in range(len(sample_points) - 1):
                    p0 = sample_points[index]
                    p1 = sample_points[index + 1]
                    if emit_segment(p0[0], p0[1], p1[0], p1[1], layer):
                        any_emitted = True
                if not any_emitted:
                    off_sheet_entity_count += 1
                continue

            if entity_type in RASTER_ENTITY_TYPES:
                raster_underlay_count += 1
                continue

            if entity_type == "WIPEOUT":
                try:
                    boundary = entity.boundary_path_wcs()
                except Exception:
                    boundary = None
                if not boundary:
                    continue
                xs: List[float] = []
                ys: List[float] = []
                for point in boundary:
                    try:
                        world = matrix.transform(point)
                        xs.append(float(world.x))
                        ys.append(float(world.y))
                    except Exception:
                        continue
                if not xs or not ys:
                    continue
                min_x, max_x = min(xs), max(xs)
                min_y, max_y = min(ys), max(ys)
                nx0, ny0 = normalize_point(min_x, max_y)
                nx1, ny1 = normalize_point(max_x, min_y)
                wipeout_records.append(
                    (
                        len(text_atoms),
                        (
                            min(nx0, nx1),
                            min(ny0, ny1),
                            max(nx0, nx1),
                            max(ny0, ny1),
                        ),
                    )
                )
                continue

    walk(msp, Matrix44(), 0, "0", "", None, None)

    for later_index, wipeout_bbox in wipeout_records:
        limit = min(later_index, len(text_atoms))
        wx0, wy0, wx1, wy1 = wipeout_bbox
        for atom in text_atoms[:limit]:
            if atom.occluded_by_wipeout:
                continue
            if wx0 < atom.nx < wx1 and wy0 < atom.ny < wy1:
                atom.occluded_by_wipeout = True

    for layout in paper_layouts:
        try:
            walk(layout, Matrix44(), 0, "0", "", str(layout.name), None)
        except Exception:
            continue

    in_frame_texts = [
        atom
        for atom in text_atoms
        if atom.in_frame and not atom.occluded_by_wipeout
    ]
    health_warnings: List[str] = []
    exploded_or_raster = len(in_frame_texts) < 15 and (
        len(lines) > 500 or raster_underlay_count > 0
    )
    if exploded_or_raster:
        health_warnings.append(
            "Low readable text count "
            f"({len(in_frame_texts)}) with {len(lines)} vector segment(s) and "
            f"{raster_underlay_count} raster underlay(s); possible exploded text or raster content."
        )
    if unresolved_xrefs:
        health_warnings.append(
            "Unresolved external reference(s): " + ", ".join(unresolved_xrefs)
        )
    if frame_source == "BORDER_FALLBACK":
        health_warnings.append(
            "Sheet border frame was not detected; using 2nd-98th percentile fallback bounds."
        )
    if node_cap_reached:
        health_warnings.append(
            f"Entity traversal stopped at node_cap={node_cap_limit}."
        )
    if max_depth_exceeded:
        health_warnings.append(
            f"Block traversal stopped beyond max_depth={max_depth_limit}."
        )

    if exploded_or_raster:
        health_status = "EXPLODED_OR_RASTER_UNREADABLE"
    elif unresolved_xrefs:
        health_status = "UNRESOLVED_XREF"
    elif frame_source == "BORDER_FALLBACK":
        health_status = "BORDER_FALLBACK"
    else:
        health_status = "HEALTHY"

    try:
        raw_units = doc.header.get("$INSUNITS", None)
        insunits = int(raw_units) if raw_units is not None else None
    except Exception:
        insunits = None

    try:
        dwg_version = str(doc.dxfversion) if doc.dxfversion else None
    except Exception:
        dwg_version = None

    return FlattenedDwgSheet(
        dxf_path=str(path),
        dwg_version=dwg_version,
        insunits=insunits,
        layout_names=layout_names,
        frame_bbox=frame_bbox,
        frame_source=frame_source,
        text_atoms=text_atoms,
        paper_space_texts=paper_space_texts,
        lines=lines,
        dimensions=dimensions,
        insert_blocks=insert_blocks,
        revclouds=revclouds,
        off_sheet_entity_count=off_sheet_entity_count,
        raster_underlay_count=raster_underlay_count,
        unresolved_xrefs=unresolved_xrefs,
        health_status=health_status,
        health_warnings=health_warnings,
    )


_SHEET_LAYOUT_NAME_RE = re.compile(r"^[GIABMSL]-?\d{1,3}$", re.IGNORECASE)


@dataclass
class _CachedWorldText:
    text: str
    raw_text: str
    source: str
    x: float
    y: float
    height_world: float
    rotation_deg: float
    layer: str
    block_path: str
    draw_index: int


@dataclass
class _CachedWorldDim:
    raw_text: str
    display_text: str
    measured_value: Optional[float]
    x: float
    y: float
    layer: str
    block_path: str


@dataclass
class _CachedWorldLine:
    x0: float
    y0: float
    x1: float
    y1: float
    layer: str


@dataclass
class _CachedWorldInsert:
    name: str
    x: float
    y: float
    layer: str


@dataclass
class _CachedWorldRevCloud:
    min_x: float
    min_y: float
    max_x: float
    max_y: float
    layer: str


@dataclass
class _CachedWorldWipeout:
    draw_index: int
    points: List[Tuple[float, float]]


@dataclass
class _WorldModelCache:
    texts: List[_CachedWorldText]
    lines: List[_CachedWorldLine]
    dimensions: List[_CachedWorldDim]
    insert_blocks: List[_CachedWorldInsert]
    revclouds: List[_CachedWorldRevCloud]
    wipeouts: List[_CachedWorldWipeout]
    raster_underlay_count: int
    max_depth_exceeded: bool
    node_cap_reached: bool
    max_depth_limit: int
    node_cap_limit: int


def _get_active_viewports(layout: Any) -> List[Any]:
    active: List[Any] = []
    for entity in layout:
        try:
            if entity.dxftype() != "VIEWPORT":
                continue
            vid = getattr(entity.dxf, "id", None)
            if vid == 1:
                continue
            status = getattr(entity.dxf, "status", 0)
            if status is None or int(status) <= 0:
                continue
            pw = float(getattr(entity.dxf, "width", 0.0) or 0.0)
            ph = float(getattr(entity.dxf, "height", 0.0) or 0.0)
            vh = float(getattr(entity.dxf, "view_height", 0.0) or 0.0)
            if (
                math.isfinite(pw)
                and math.isfinite(ph)
                and math.isfinite(vh)
                and pw > 1.0
                and ph > 1.0
                and vh > 0.0
            ):
                active.append(entity)
        except Exception:
            continue
    return active


def _msp_has_single_border_block(doc: Any, msp: Any, off_frozen: Set[str]) -> bool:
    count = 0
    for entity in msp:
        try:
            if entity.dxftype() != "INSERT":
                continue
            name = str(entity.dxf.name)
        except Exception:
            continue
        lower_name = name.lower()
        if not (
            lower_name == "border"
            or lower_name.startswith("border1_")
            or "revision_border" in lower_name
        ):
            continue
        block = doc.blocks.get(name)
        if block is None or _is_xref_block(block):
            continue
        insert_layer = _resolve_layer(entity, "0")
        if _is_layer_disabled(insert_layer, off_frozen):
            continue
        count += 1
        if count > 1:
            return False
    return count == 1


def detect_sheet_layouts(doc: Any) -> List[str]:
    """Detect compiled multi-sheet Paper Space layouts ordered by taborder.

    Returns [] for single-sheet Model Space DWGs (preserving legacy behavior).
    """
    try:
        off_frozen = {
            str(layer.dxf.name).upper()
            for layer in doc.layers
            if layer.is_off() or layer.is_frozen()
        }
    except Exception:
        off_frozen = set()

    candidates: List[Tuple[int, str, Any]] = []
    for layout in doc.layouts:
        try:
            if getattr(layout, "is_modelspace", False) or str(layout.name) == "Model":
                continue
            taborder = int(getattr(layout.dxf, "taborder", 9999) or 9999)
            candidates.append((taborder, str(layout.name), layout))
        except Exception:
            continue
    candidates.sort(key=lambda item: (item[0], item[1]))

    substantive: List[Tuple[str, int, int, bool]] = []
    for _, name, layout in candidates:
        try:
            active_vps = _get_active_viewports(layout)
            non_vp_count = 0
            has_border_or_tb = False
            for entity in layout:
                try:
                    etype = entity.dxftype()
                except Exception:
                    continue
                if etype == "VIEWPORT":
                    continue
                non_vp_count += 1
                if etype == "INSERT":
                    ins_name = str(getattr(entity.dxf, "name", "") or "").lower()
                    if "border" in ins_name or "title" in ins_name:
                        has_border_or_tb = True
            if (
                len(active_vps) >= 1
                or non_vp_count >= 15
                or (has_border_or_tb and non_vp_count >= 3)
            ):
                substantive.append((name, len(active_vps), non_vp_count, has_border_or_tb))
        except Exception:
            continue

    if len(substantive) < 2:
        return []

    vp_layout_count = sum(1 for _, vc, _, _ in substantive if vc >= 1)
    rich_non_vp_count = sum(1 for _, _, nc, _ in substantive if nc >= 15)
    tb_rich_count = sum(1 for _, _, nc, tb in substantive if tb and nc >= 15)
    code_named_count = len(
        {
            name.upper()
            for name, _, nc, _ in substantive
            if nc >= 5 and _SHEET_LAYOUT_NAME_RE.match(name.strip())
        }
    )

    if _msp_has_single_border_block(doc, doc.modelspace(), off_frozen) and vp_layout_count < 2:
        return []

    qualifies = (
        vp_layout_count >= 2
        or (vp_layout_count >= 1 and rich_non_vp_count >= 1)
        or tb_rich_count >= 2
        or code_named_count >= 2
    )
    if not qualifies:
        return []
    return [name for name, _, _, _ in substantive]


def build_world_model_cache(
    doc: Any,
    off_frozen: Set[str],
    max_depth: int = 8,
    node_cap: int = 250_000,
    layout_count: int = 1,
) -> _WorldModelCache:
    """Walk Model Space once and cache world-space primitives for fast multi-layout projection."""
    msp = doc.modelspace()
    texts: List[_CachedWorldText] = []
    lines: List[_CachedWorldLine] = []
    dimensions: List[_CachedWorldDim] = []
    insert_blocks: List[_CachedWorldInsert] = []
    revclouds: List[_CachedWorldRevCloud] = []
    wipeouts: List[_CachedWorldWipeout] = []
    raster_underlay_count = 0
    visited_nodes = 0
    max_depth_exceeded = False
    node_cap_reached = False
    draw_index = 0

    max_depth_limit = max(0, int(max_depth))
    effective_node_cap = max(
        int(node_cap), min(2_000_000, int(node_cap) * max(1, int(layout_count)))
    )

    def world_rotation_deg(matrix: Matrix44, local_deg: float) -> float:
        try:
            angle = math.radians(float(local_deg))
            direction = matrix.transform_direction(
                Vec3(math.cos(angle), math.sin(angle), 0.0)
            )
            if direction.magnitude < 1e-12:
                return 0.0
            return math.degrees(math.atan2(direction.y, direction.x)) % 360.0
        except Exception:
            return float(local_deg) % 360.0

    def world_text_height(matrix: Matrix44, height: float) -> float:
        try:
            direction = matrix.transform_direction(Vec3(0.0, float(height), 0.0))
            value = float(direction.magnitude)
            if math.isfinite(value):
                return value
        except Exception:
            pass
        try:
            return abs(float(height))
        except Exception:
            return 0.0

    def source_for(base_source: str, mode: Optional[str]) -> str:
        if mode == "ACAD_TABLE":
            return "ACAD_TABLE"
        if mode == "DIM":
            return "DIM_MTEXT" if base_source == "MTEXT" else "DIM_TEXT"
        if base_source in TEXT_SOURCES:
            return base_source
        return base_source

    def add_text(
        raw_text: str,
        text: str,
        base_source: str,
        matrix: Matrix44,
        local_point: Any,
        local_height: float,
        local_rotation: float,
        layer: str,
        block_path: str,
        source_mode: Optional[str],
    ) -> None:
        nonlocal draw_index
        if not text or local_point is None:
            return
        try:
            world = matrix.transform(local_point)
            wx, wy = float(world.x), float(world.y)
        except Exception:
            return
        if not (math.isfinite(wx) and math.isfinite(wy)):
            return
        texts.append(
            _CachedWorldText(
                text=text,
                raw_text=raw_text,
                source=source_for(base_source, source_mode),
                x=wx,
                y=wy,
                height_world=world_text_height(matrix, local_height),
                rotation_deg=world_rotation_deg(matrix, local_rotation),
                layer=layer,
                block_path=block_path,
                draw_index=draw_index,
            )
        )
        draw_index += 1

    def walk(
        entities: Iterable[Any],
        matrix: Matrix44,
        depth: int,
        parent_layer: str,
        block_path: str,
        source_mode: Optional[str],
    ) -> None:
        nonlocal raster_underlay_count, visited_nodes, max_depth_exceeded, node_cap_reached, draw_index
        if depth > max_depth_limit:
            max_depth_exceeded = True
            return
        for entity in entities:
            if visited_nodes >= effective_node_cap:
                node_cap_reached = True
                return
            visited_nodes += 1
            try:
                entity_type = entity.dxftype()
            except Exception:
                continue
            layer = _resolve_layer(entity, parent_layer)
            if _is_layer_disabled(layer, off_frozen):
                continue

            if entity_type in ("TEXT", "ATTRIB"):
                try:
                    raw = entity.dxf.get("text", "") or ""
                    text = clean_cad_text(raw)
                    _, p1, p2 = entity.get_placement()
                    placement = p2 if p2 is not None else p1
                    height = float(entity.dxf.get("height", 2.5) or 2.5)
                    rotation = float(entity.dxf.get("rotation", 0.0) or 0.0)
                except Exception:
                    continue
                add_text(
                    str(raw),
                    text,
                    "ATTRIB" if entity_type == "ATTRIB" else "TEXT",
                    matrix,
                    placement,
                    height,
                    rotation,
                    layer,
                    block_path,
                    source_mode,
                )
                continue

            if entity_type == "MTEXT":
                try:
                    raw = entity.dxf.get("text", "") or ""
                    try:
                        plain = entity.plain_text()
                    except Exception:
                        plain = _plain_mtext_safe(raw)
                    text = clean_cad_text(plain)
                    placement = entity.dxf.insert
                    height = float(entity.dxf.get("char_height", 2.5) or 2.5)
                    try:
                        rotation = float(entity.get_rotation())
                    except Exception:
                        rotation = float(entity.dxf.get("rotation", 0.0) or 0.0)
                except Exception:
                    continue
                add_text(
                    str(raw),
                    text,
                    "MTEXT",
                    matrix,
                    placement,
                    height,
                    rotation,
                    layer,
                    block_path,
                    source_mode,
                )
                continue

            if entity_type == "INSERT":
                try:
                    name = str(entity.dxf.name)
                except Exception:
                    continue
                try:
                    insertion = matrix.transform(entity.dxf.insert)
                    wx, wy = float(insertion.x), float(insertion.y)
                    if math.isfinite(wx) and math.isfinite(wy):
                        insert_blocks.append(_CachedWorldInsert(name=name, x=wx, y=wy, layer=layer))
                except Exception:
                    pass
                for attrib in getattr(entity, "attribs", []) or []:
                    try:
                        attrib_layer = _resolve_layer(attrib, layer)
                        if _is_layer_disabled(attrib_layer, off_frozen):
                            continue
                        raw = attrib.dxf.get("text", "") or ""
                        text = clean_cad_text(raw)
                        _, p1, p2 = attrib.get_placement()
                        placement = p2 if p2 is not None else p1
                        height = float(attrib.dxf.get("height", 2.5) or 2.5)
                        rotation = float(attrib.dxf.get("rotation", 0.0) or 0.0)
                    except Exception:
                        continue
                    add_text(
                        str(raw),
                        text,
                        "ATTRIB",
                        matrix,
                        placement,
                        height,
                        rotation,
                        attrib_layer,
                        _join_block_path(block_path, name),
                        source_mode,
                    )
                child_block = doc.blocks.get(name)
                if child_block is None or _is_xref_block(child_block):
                    continue
                child_matrix = _safe_matrix(entity)
                if child_matrix is None:
                    continue
                try:
                    combined = child_matrix @ matrix
                except Exception:
                    continue
                walk(
                    child_block,
                    combined,
                    depth + 1,
                    layer,
                    _join_block_path(block_path, name),
                    source_mode,
                )
                continue

            if entity_type == "DIMENSION":
                try:
                    raw_text = str(entity.dxf.get("text", "") or "").strip()
                except Exception:
                    raw_text = ""
                measured = _safe_dimension_measurement(entity)
                try:
                    geom_name = str(entity.dxf.get("geometry", "") or "")
                except Exception:
                    geom_name = ""
                geometry_block = doc.blocks.get(geom_name) if geom_name else None
                display_text = ""
                world_point: Optional[Tuple[float, float]] = None
                if geometry_block is not None and not _is_xref_block(geometry_block):
                    display_text, wx, wy = _find_dimension_geometry_text(
                        doc, geometry_block, matrix, off_frozen
                    )
                    if wx is not None and wy is not None:
                        world_point = (wx, wy)
                if not display_text:
                    if raw_text and raw_text != "<>":
                        display_text = clean_cad_text(
                            _plain_mtext_safe(
                                raw_text.replace("<>", _format_measurement(measured))
                            )
                        )
                    else:
                        display_text = _format_measurement(measured)
                if world_point is None:
                    for attr_name in ("defpoint", "text_midpoint", "insert"):
                        try:
                            candidate = entity.dxf.get(attr_name, None)
                        except Exception:
                            candidate = None
                        if candidate is not None:
                            try:
                                transformed = matrix.transform(candidate)
                                world_point = (float(transformed.x), float(transformed.y))
                                break
                            except Exception:
                                continue
                if world_point is not None and math.isfinite(world_point[0]) and math.isfinite(world_point[1]):
                    dimensions.append(
                        _CachedWorldDim(
                            raw_text=raw_text,
                            display_text=display_text,
                            measured_value=measured,
                            x=world_point[0],
                            y=world_point[1],
                            layer=layer,
                            block_path=block_path,
                        )
                    )
                if geometry_block is not None and not _is_xref_block(geometry_block):
                    walk(
                        geometry_block,
                        matrix,
                        depth + 1,
                        layer,
                        _join_block_path(block_path, geom_name),
                        "DIM",
                    )
                continue

            if entity_type == "ACAD_TABLE":
                block_name = ""
                for attr_name in ("geometry", "block_name"):
                    try:
                        if entity.dxf.hasattr(attr_name):
                            val = entity.dxf.get(attr_name, None)
                            if val:
                                block_name = str(val)
                                break
                    except Exception:
                        continue
                table_block = doc.blocks.get(block_name) if block_name else None
                if table_block is not None and not _is_xref_block(table_block):
                    table_matrix = matrix
                    try:
                        insert = entity.dxf.get("insert", None)
                        if insert is not None:
                            table_matrix = Matrix44.translate(
                                float(insert.x), float(insert.y), float(insert.z)
                            ) @ matrix
                    except Exception:
                        table_matrix = matrix
                    walk(
                        table_block,
                        table_matrix,
                        depth + 1,
                        layer,
                        _join_block_path(block_path, block_name),
                        "ACAD_TABLE",
                    )
                continue

            if entity_type in ("MULTILEADER", "MLEADER"):
                raw, local_pos, extra = _mleader_position(entity)
                if not raw:
                    continue
                rotation, height = extra if extra is not None else (0.0, 2.5)
                add_text(
                    str(raw),
                    clean_cad_text(_plain_mtext_safe(raw)),
                    "MLEADER",
                    matrix,
                    local_pos,
                    height,
                    rotation,
                    layer,
                    block_path,
                    source_mode,
                )
                continue

            if entity_type == "LINE":
                try:
                    start = matrix.transform(entity.dxf.start)
                    end = matrix.transform(entity.dxf.end)
                    x0, y0, x1, y1 = float(start.x), float(start.y), float(end.x), float(end.y)
                    if all(math.isfinite(v) for v in (x0, y0, x1, y1)):
                        lines.append(_CachedWorldLine(x0, y0, x1, y1, layer))
                except Exception:
                    continue
                continue

            if entity_type == "LWPOLYLINE":
                try:
                    raw_points = list(entity.get_points("xyseb"))
                except Exception:
                    continue
                transformed: List[Tuple[float, float]] = []
                try:
                    for point in raw_points:
                        world = matrix.transform(Vec3(float(point[0]), float(point[1]), 0.0))
                        transformed.append((float(world.x), float(world.y)))
                except Exception:
                    continue
                if not transformed:
                    continue
                try:
                    is_closed = bool(getattr(entity, "closed", False))
                except Exception:
                    is_closed = False
                for index in range(len(transformed) - 1):
                    p0, p1 = transformed[index], transformed[index + 1]
                    lines.append(_CachedWorldLine(p0[0], p0[1], p1[0], p1[1], layer))
                if is_closed and len(transformed) >= 2 and (len(transformed) == 2 or transformed[0] != transformed[-1]):
                    p0, p1 = transformed[-1], transformed[0]
                    lines.append(_CachedWorldLine(p0[0], p0[1], p1[0], p1[1], layer))
                if _is_revcloud_lwpolyline(raw_points, layer):
                    xs = [pt[0] for pt in transformed]
                    ys = [pt[1] for pt in transformed]
                    revclouds.append(
                        _CachedWorldRevCloud(min(xs), min(ys), max(xs), max(ys), layer)
                    )
                continue

            if entity_type == "POLYLINE":
                try:
                    transformed = []
                    for point in entity.points():
                        world = matrix.transform(point)
                        transformed.append((float(world.x), float(world.y)))
                except Exception:
                    continue
                if not transformed:
                    continue
                try:
                    is_closed = bool(getattr(entity, "is_closed", False))
                except Exception:
                    is_closed = False
                for index in range(len(transformed) - 1):
                    p0, p1 = transformed[index], transformed[index + 1]
                    lines.append(_CachedWorldLine(p0[0], p0[1], p1[0], p1[1], layer))
                if is_closed and len(transformed) >= 2 and transformed[0] != transformed[-1]:
                    p0, p1 = transformed[-1], transformed[0]
                    lines.append(_CachedWorldLine(p0[0], p0[1], p1[0], p1[1], layer))
                continue

            if entity_type in ("CIRCLE", "ARC"):
                try:
                    center = Vec3(entity.dxf.center)
                    radius = float(entity.dxf.radius)
                except Exception:
                    continue
                if not math.isfinite(radius) or radius <= 0.0:
                    continue
                if entity_type == "CIRCLE":
                    start_angle, sweep, segments = 0.0, 360.0, 12
                else:
                    start_angle = float(entity.dxf.start_angle)
                    end_angle = float(entity.dxf.end_angle)
                    if end_angle <= start_angle:
                        end_angle += 360.0
                    sweep, segments = end_angle - start_angle, 8
                sample_points: List[Tuple[float, float]] = []
                for index in range(segments + 1):
                    angle = math.radians(start_angle + sweep * (index / segments))
                    local_point = Vec3(
                        center.x + radius * math.cos(angle),
                        center.y + radius * math.sin(angle),
                        center.z,
                    )
                    try:
                        world = matrix.transform(local_point)
                        sample_points.append((float(world.x), float(world.y)))
                    except Exception:
                        continue
                for index in range(len(sample_points) - 1):
                    p0, p1 = sample_points[index], sample_points[index + 1]
                    lines.append(_CachedWorldLine(p0[0], p0[1], p1[0], p1[1], layer))
                continue

            if entity_type in RASTER_ENTITY_TYPES:
                raster_underlay_count += 1
                continue

            if entity_type == "WIPEOUT":
                try:
                    boundary = entity.boundary_path_wcs()
                except Exception:
                    boundary = None
                if not boundary:
                    continue
                pts: List[Tuple[float, float]] = []
                for point in boundary:
                    try:
                        world = matrix.transform(point)
                        pts.append((float(world.x), float(world.y)))
                    except Exception:
                        continue
                if pts:
                    wipeouts.append(_CachedWorldWipeout(draw_index=draw_index, points=pts))
                    draw_index += 1
                continue

    walk(msp, Matrix44(), 0, "0", "", None)
    return _WorldModelCache(
        texts=texts,
        lines=lines,
        dimensions=dimensions,
        insert_blocks=insert_blocks,
        revclouds=revclouds,
        wipeouts=wipeouts,
        raster_underlay_count=raster_underlay_count,
        max_depth_exceeded=max_depth_exceeded,
        node_cap_reached=node_cap_reached,
        max_depth_limit=max_depth_limit,
        node_cap_limit=effective_node_cap,
    )


def _detect_paper_layout_frame(
    doc: Any,
    layout: Any,
    off_frozen: Set[str],
    active_vps: Sequence[Any],
) -> Tuple[Tuple[float, float, float, float], str]:
    layout_name = str(getattr(layout, "name", "") or "Layout")

    # Priority 1: explicit Border / Border1_* / Revision_Border block insert in this layout
    best_border: Optional[Tuple[float, float, float, float]] = None
    best_border_name = "Border"
    best_border_area = -1.0
    for entity in layout:
        try:
            if entity.dxftype() != "INSERT":
                continue
            name = str(entity.dxf.name)
        except Exception:
            continue
        lower_name = name.lower()
        if not (
            lower_name == "border"
            or lower_name.startswith("border1_")
            or "revision_border" in lower_name
        ):
            continue
        block = doc.blocks.get(name)
        if block is None or _is_xref_block(block):
            continue
        matrix = _safe_matrix(entity)
        if matrix is None:
            continue
        try:
            insert_layer = _resolve_layer(entity, "0")
            if _is_layer_disabled(insert_layer, off_frozen):
                continue
            bbox = _block_line_bbox(doc, block, matrix, 0, insert_layer, off_frozen)
        except Exception:
            bbox = None
        if bbox is None:
            continue
        width = bbox[2] - bbox[0]
        height = bbox[3] - bbox[1]
        if width <= 10.0 or height <= 10.0:
            continue
        area = width * height
        if area > best_border_area:
            best_border_area = area
            best_border = bbox
            best_border_name = name

    if best_border is not None:
        return best_border, f"BLOCK:{best_border_name}"

    # Collect Paper Space probe points (excluding VIEWPORT entities) + viewport paper rects
    non_vp_entities = []
    for entity in layout:
        try:
            if entity.dxftype() != "VIEWPORT":
                non_vp_entities.append(entity)
        except Exception:
            continue

    points: List[Tuple[float, float]] = []
    texts: List[Tuple[str, float, float]] = []
    _collect_frame_probe(
        doc,
        non_vp_entities,
        Matrix44(),
        0,
        "0",
        off_frozen,
        points,
        texts,
        {"nodes": 0},
    )

    vp_rects: List[Tuple[float, float, float, float]] = []
    for vp in active_vps:
        try:
            c = vp.dxf.center
            pw = float(vp.dxf.width)
            ph = float(vp.dxf.height)
            vp_rects.append((float(c.x) - pw * 0.5, float(c.y) - ph * 0.5, float(c.x) + pw * 0.5, float(c.y) + ph * 0.5))
        except Exception:
            continue

    trimmed = _percentile_bbox(points)
    trimmed_area = (
        max(1e-9, (trimmed[2] - trimmed[0]) * (trimmed[3] - trimmed[1]))
        if trimmed is not None
        else 0.0
    )

    # Priority 2: outer axis-aligned rect in layout with title-block cue
    best_rect: Optional[Tuple[float, float, float, float]] = None
    best_rect_area = -1.0
    if trimmed_area > 0.0:
        for rect in _collect_rect_candidates(non_vp_entities, off_frozen):
            x0, y0, x1, y1 = rect
            width = x1 - x0
            height = y1 - y0
            if width <= 0.0 or height <= 0.0:
                continue
            ratio = width / height
            if not (1.15 <= ratio <= 1.85):
                continue
            area = width * height
            if area < 0.25 * trimmed_area:
                continue
            if any(
                x0 <= tx <= x1
                and y0 <= ty <= y1
                and any(cue in text.lower() for cue in TITLE_BLOCK_CUES)
                for text, tx, ty in texts
            ):
                if area > best_rect_area:
                    best_rect_area = area
                    best_rect = rect
    if best_rect is not None:
        return best_rect, "OUTER_RECT"

    # Priority 3: DXF layout paper size (when content lies within paper +/- 10%)
    try:
        paper_w = float(getattr(layout.dxf, "paper_width", 0.0) or 0.0)
        paper_h = float(getattr(layout.dxf, "paper_height", 0.0) or 0.0)
    except Exception:
        paper_w, paper_h = 0.0, 0.0

    if math.isfinite(paper_w) and math.isfinite(paper_h) and paper_w > 50.0 and paper_h > 50.0:
        pad_x = 0.10 * paper_w
        pad_y = 0.10 * paper_h
        all_in_paper = True
        for rx0, ry0, rx1, ry1 in vp_rects:
            if rx0 < -pad_x or rx1 > paper_w + pad_x or ry0 < -pad_y or ry1 > paper_h + pad_y:
                all_in_paper = False
                break
        if all_in_paper and trimmed is not None:
            if (
                trimmed[0] < -pad_x
                or trimmed[2] > paper_w + pad_x
                or trimmed[1] < -pad_y
                or trimmed[3] > paper_h + pad_y
            ):
                all_in_paper = False
        if all_in_paper and (vp_rects or points):
            return (0.0, 0.0, paper_w, paper_h), f"LAYOUT_PAPER:{layout_name}"

    # Priority 4: union of active viewport rects + Paper Space probe points
    union_xs: List[float] = []
    union_ys: List[float] = []
    for rx0, ry0, rx1, ry1 in vp_rects:
        union_xs.extend((rx0, rx1))
        union_ys.extend((ry0, ry1))
    if trimmed is not None:
        union_xs.extend((trimmed[0], trimmed[2]))
        union_ys.extend((trimmed[1], trimmed[3]))
    if union_xs and union_ys:
        ux0, ux1 = min(union_xs), max(union_xs)
        uy0, uy1 = min(union_ys), max(union_ys)
        if ux1 > ux0 and uy1 > uy0:
            if vp_rects:
                return (ux0, uy0, ux1, uy1), f"LAYOUT_VIEWPORTS:{layout_name}"
            return (ux0, uy0, ux1, uy1), "BORDER_FALLBACK"

    if trimmed is not None:
        return trimmed, "BORDER_FALLBACK"
    return (0.0, 0.0, 841.0, 594.0), "BORDER_FALLBACK"


def flatten_dxf_doc_layout(
    doc: Any,
    dxf_path: Path,
    layout_name: str,
    *,
    off_frozen: Optional[Set[str]] = None,
    unresolved_xrefs: Optional[List[str]] = None,
    msp_cache: Optional[_WorldModelCache] = None,
    max_depth: int = 8,
    node_cap: int = 250_000,
) -> FlattenedDwgSheet:
    """Flatten a single Paper Space layout (projecting active viewports + direct entities)."""
    path = Path(dxf_path)
    layout = doc.layouts.get(layout_name)
    if layout is None:
        raise KeyError(f"Layout '{layout_name}' not found in DXF.")

    if off_frozen is None:
        try:
            off_frozen = {
                str(layer.dxf.name).upper()
                for layer in doc.layers
                if layer.is_off() or layer.is_frozen()
            }
        except Exception:
            off_frozen = set()
    if unresolved_xrefs is None:
        unresolved_xrefs = _collect_unresolved_xrefs(doc, path)

    active_vps = _get_active_viewports(layout)
    frame_bbox, frame_source = _detect_paper_layout_frame(doc, layout, off_frozen, active_vps)
    fx0, fy0, fx1, fy1 = frame_bbox
    fw = max(fx1 - fx0, 1e-9)
    fh = max(fy1 - fy0, 1e-9)
    frame_clip = (
        fx0 - 0.02 * fw,
        fy0 - 0.02 * fh,
        fx1 + 0.02 * fw,
        fy1 + 0.02 * fh,
    )

    def in_frame_clip(px: float, py: float) -> bool:
        return frame_clip[0] <= px <= frame_clip[2] and frame_clip[1] <= py <= frame_clip[3]

    def normalize_point(px: float, py: float) -> Tuple[float, float]:
        return ((px - fx0) / fw, (fy1 - py) / fh)

    text_atoms: List[DwgTextAtom] = []
    lines: List[DwgLineSeg] = []
    dimensions: List[DwgDimensionAtom] = []
    insert_blocks: List[DwgInsertRef] = []
    revclouds: List[DwgRevCloudPoly] = []
    off_sheet_entity_count = 0
    raster_underlay_count = 0
    max_depth_exceeded = False
    node_cap_reached = False
    max_depth_limit = max(0, int(max_depth))
    node_cap_limit = max(0, int(node_cap))

    # Project Model Space through each active viewport
    if active_vps:
        if msp_cache is None:
            msp_cache = build_world_model_cache(
                doc, off_frozen, max_depth=max_depth_limit, node_cap=node_cap_limit
            )
        raster_underlay_count += msp_cache.raster_underlay_count
        max_depth_exceeded = max_depth_exceeded or msp_cache.max_depth_exceeded
        node_cap_reached = node_cap_reached or msp_cache.node_cap_reached
        node_cap_limit = max(node_cap_limit, msp_cache.node_cap_limit)

        for vp in active_vps:
            try:
                center = vp.dxf.center
                pcx, pcy = float(center.x), float(center.y)
                pw = float(vp.dxf.width)
                ph = float(vp.dxf.height)
                vh = float(vp.dxf.view_height)
                vc = vp.dxf.view_center_point
                vt = vp.dxf.view_target_point
                twist_deg = float(getattr(vp.dxf, "view_twist_angle", 0.0) or 0.0)
            except Exception:
                continue
            scale = ph / vh
            if not (math.isfinite(scale) and scale > 0.0):
                continue
            mcx = float(vt.x) + float(vc.x)
            mcy = float(vt.y) + float(vc.y)
            mw = vh * (pw / ph)
            vp_rect = (pcx - pw * 0.5, pcy - ph * 0.5, pcx + pw * 0.5, pcy + ph * 0.5)
            eff_clip = (
                max(vp_rect[0], frame_clip[0]),
                max(vp_rect[1], frame_clip[1]),
                min(vp_rect[2], frame_clip[2]),
                min(vp_rect[3], frame_clip[3]),
            )
            if eff_clip[0] >= eff_clip[2] or eff_clip[1] >= eff_clip[3]:
                continue

            twist_rad = math.radians(twist_deg)
            cos_t = math.cos(twist_rad)
            sin_t = math.sin(twist_rad)

            if abs(twist_deg) < 1e-6:
                half_w = mw * 0.55
                half_h = vh * 0.55
            else:
                rad = math.hypot(mw * 0.5, vh * 0.5) * 1.1
                half_w = rad
                half_h = rad
            wx_min, wx_max = mcx - half_w, mcx + half_w
            wy_min, wy_max = mcy - half_h, mcy + half_h

            try:
                vp_frozen = {str(name).upper() for name in vp.frozen_layers}
            except Exception:
                vp_frozen = set()

            def vp_layer_frozen(layer_name: str) -> bool:
                return bool(vp_frozen) and (layer_name or "0").upper() in vp_frozen

            def project(wx: float, wy: float) -> Tuple[float, float]:
                dx = wx - mcx
                dy = wy - mcy
                if abs(twist_deg) >= 1e-6:
                    rx = dx * cos_t - dy * sin_t
                    ry = dx * sin_t + dy * cos_t
                else:
                    rx, ry = dx, dy
                return (pcx + rx * scale, pcy + ry * scale)

            def in_eff_clip(px: float, py: float) -> bool:
                return eff_clip[0] <= px <= eff_clip[2] and eff_clip[1] <= py <= eff_clip[3]

            vp_wipeouts: List[Tuple[int, Tuple[float, float, float, float]]] = []
            for wo in msp_cache.wipeouts:
                pxs: List[float] = []
                pys: List[float] = []
                for wx, wy in wo.points:
                    px, py = project(wx, wy)
                    pxs.append(px)
                    pys.append(py)
                if not pxs:
                    continue
                if max(pxs) < eff_clip[0] or min(pxs) > eff_clip[2] or max(pys) < eff_clip[1] or min(pys) > eff_clip[3]:
                    continue
                nx0, ny0 = normalize_point(min(pxs), max(pys))
                nx1, ny1 = normalize_point(max(pxs), min(pys))
                vp_wipeouts.append((wo.draw_index, (min(nx0, nx1), min(ny0, ny1), max(nx0, nx1), max(ny0, ny1))))

            for seg in msp_cache.lines:
                if vp_layer_frozen(seg.layer):
                    continue
                if (
                    (seg.x0 < wx_min and seg.x1 < wx_min)
                    or (seg.x0 > wx_max and seg.x1 > wx_max)
                    or (seg.y0 < wy_min and seg.y1 < wy_min)
                    or (seg.y0 > wy_max and seg.y1 > wy_max)
                ):
                    continue
                p0x, p0y = project(seg.x0, seg.y0)
                p1x, p1y = project(seg.x1, seg.y1)
                clipped = _clip_segment(p0x, p0y, p1x, p1y, eff_clip)
                if clipped is None:
                    continue
                nx0, ny0 = normalize_point(clipped[0], clipped[1])
                nx1, ny1 = normalize_point(clipped[2], clipped[3])
                lines.append(DwgLineSeg(nx0, ny0, nx1, ny1, seg.layer))

            for wt in msp_cache.texts:
                if vp_layer_frozen(wt.layer):
                    continue
                if wt.x < wx_min or wt.x > wx_max or wt.y < wy_min or wt.y > wy_max:
                    continue
                px, py = project(wt.x, wt.y)
                if not in_eff_clip(px, py):
                    continue
                nx, ny = normalize_point(px, py)
                occluded = False
                for wo_idx, (bx0, by0, bx1, by1) in vp_wipeouts:
                    if wo_idx > wt.draw_index and bx0 < nx < bx1 and by0 < ny < by1:
                        occluded = True
                        break
                text_atoms.append(
                    DwgTextAtom(
                        text=wt.text,
                        raw_text=wt.raw_text,
                        source=wt.source,
                        x=px,
                        y=py,
                        nx=nx,
                        ny=ny,
                        height_norm=(wt.height_world * scale) / fh,
                        rotation_deg=(wt.rotation_deg + twist_deg) % 360.0,
                        layer=wt.layer,
                        block_path=wt.block_path,
                        in_frame=True,
                        occluded_by_wipeout=occluded,
                        layout_name=str(layout_name),
                    )
                )

            for wd in msp_cache.dimensions:
                if vp_layer_frozen(wd.layer):
                    continue
                if wd.x < wx_min or wd.x > wx_max or wd.y < wy_min or wd.y > wy_max:
                    continue
                px, py = project(wd.x, wd.y)
                if not in_eff_clip(px, py):
                    continue
                nx, ny = normalize_point(px, py)
                dimensions.append(
                    DwgDimensionAtom(
                        raw_text=wd.raw_text,
                        display_text=wd.display_text,
                        measured_value=wd.measured_value,
                        nx=nx,
                        ny=ny,
                        layer=wd.layer,
                        block_path=wd.block_path,
                    )
                )

            for wi in msp_cache.insert_blocks:
                if vp_layer_frozen(wi.layer):
                    continue
                if wi.x < wx_min or wi.x > wx_max or wi.y < wy_min or wi.y > wy_max:
                    continue
                px, py = project(wi.x, wi.y)
                if not in_eff_clip(px, py):
                    continue
                nx, ny = normalize_point(px, py)
                insert_blocks.append(DwgInsertRef(name=wi.name, nx=nx, ny=ny, layer=wi.layer))

            for rc in msp_cache.revclouds:
                if vp_layer_frozen(rc.layer):
                    continue
                if rc.max_x < wx_min or rc.min_x > wx_max or rc.max_y < wy_min or rc.min_y > wy_max:
                    continue
                p_corners = [
                    project(rc.min_x, rc.min_y),
                    project(rc.max_x, rc.min_y),
                    project(rc.max_x, rc.max_y),
                    project(rc.min_x, rc.max_y),
                ]
                px0, px1 = min(p[0] for p in p_corners), max(p[0] for p in p_corners)
                py0, py1 = min(p[1] for p in p_corners), max(p[1] for p in p_corners)
                if eff_clip[0] <= px0 and px1 <= eff_clip[2] and eff_clip[1] <= py0 and py1 <= eff_clip[3]:
                    nx0, ny0 = normalize_point(px0, py1)
                    nx1, ny1 = normalize_point(px1, py0)
                    revclouds.append(
                        DwgRevCloudPoly(
                            rect_norm=(min(nx0, nx1), min(ny0, ny1), max(nx0, nx1), max(ny0, ny1)),
                            layer=rc.layer,
                        )
                    )

    # Walk the layout's own Paper Space entities directly into the same frame_bbox
    ps_visited = 0
    ps_wipeouts: List[Tuple[int, Tuple[float, float, float, float]]] = []
    ps_text_start_idx = len(text_atoms)

    def ps_world_rotation(matrix: Matrix44, local_deg: float) -> float:
        try:
            angle = math.radians(float(local_deg))
            direction = matrix.transform_direction(Vec3(math.cos(angle), math.sin(angle), 0.0))
            if direction.magnitude < 1e-12:
                return 0.0
            return math.degrees(math.atan2(direction.y, direction.x)) % 360.0
        except Exception:
            return float(local_deg) % 360.0

    def ps_world_height(matrix: Matrix44, height: float) -> float:
        try:
            direction = matrix.transform_direction(Vec3(0.0, float(height), 0.0))
            value = float(direction.magnitude)
            if math.isfinite(value):
                return value
        except Exception:
            pass
        try:
            return abs(float(height))
        except Exception:
            return 0.0

    def ps_emit_segment(x0: float, y0: float, x1: float, y1: float, layer: str) -> bool:
        clipped = _clip_segment(x0, y0, x1, y1, frame_clip)
        if clipped is None:
            return False
        nx0, ny0 = normalize_point(clipped[0], clipped[1])
        nx1, ny1 = normalize_point(clipped[2], clipped[3])
        lines.append(DwgLineSeg(nx0, ny0, nx1, ny1, layer))
        return True

    def ps_source_for(base_source: str, mode: Optional[str]) -> str:
        if mode == "ACAD_TABLE":
            return "ACAD_TABLE"
        if mode == "DIM":
            return "DIM_MTEXT" if base_source == "MTEXT" else "DIM_TEXT"
        return base_source

    def ps_add_text(
        raw_text: str,
        text: str,
        base_source: str,
        matrix: Matrix44,
        local_point: Any,
        local_height: float,
        local_rotation: float,
        layer: str,
        block_path: str,
        source_mode: Optional[str],
    ) -> None:
        nonlocal off_sheet_entity_count
        if not text or local_point is None:
            return
        try:
            world = matrix.transform(local_point)
            wx, wy = float(world.x), float(world.y)
        except Exception:
            return
        nx, ny = normalize_point(wx, wy)
        inside = in_frame_clip(wx, wy)
        if not inside:
            off_sheet_entity_count += 1
        text_atoms.append(
            DwgTextAtom(
                text=text,
                raw_text=raw_text,
                source=ps_source_for(base_source, source_mode),
                x=wx,
                y=wy,
                nx=nx,
                ny=ny,
                height_norm=ps_world_height(matrix, local_height) / fh,
                rotation_deg=ps_world_rotation(matrix, local_rotation),
                layer=layer,
                block_path=block_path,
                in_frame=inside,
                occluded_by_wipeout=False,
                layout_name=str(layout_name),
            )
        )

    def walk_paper(
        entities: Iterable[Any],
        matrix: Matrix44,
        depth: int,
        parent_layer: str,
        block_path: str,
        source_mode: Optional[str],
    ) -> None:
        nonlocal ps_visited, off_sheet_entity_count, raster_underlay_count, max_depth_exceeded, node_cap_reached
        if depth > max_depth_limit:
            max_depth_exceeded = True
            return
        for entity in entities:
            if ps_visited >= node_cap_limit:
                node_cap_reached = True
                return
            ps_visited += 1
            try:
                entity_type = entity.dxftype()
            except Exception:
                continue
            if depth == 0 and entity_type == "VIEWPORT":
                continue
            layer = _resolve_layer(entity, parent_layer)
            if _is_layer_disabled(layer, off_frozen):
                continue

            if entity_type in ("TEXT", "ATTRIB"):
                try:
                    raw = entity.dxf.get("text", "") or ""
                    text = clean_cad_text(raw)
                    _, p1, p2 = entity.get_placement()
                    placement = p2 if p2 is not None else p1
                    height = float(entity.dxf.get("height", 2.5) or 2.5)
                    rotation = float(entity.dxf.get("rotation", 0.0) or 0.0)
                except Exception:
                    continue
                ps_add_text(
                    str(raw),
                    text,
                    "ATTRIB" if entity_type == "ATTRIB" else "TEXT",
                    matrix,
                    placement,
                    height,
                    rotation,
                    layer,
                    block_path,
                    source_mode,
                )
                continue

            if entity_type == "MTEXT":
                try:
                    raw = entity.dxf.get("text", "") or ""
                    try:
                        plain = entity.plain_text()
                    except Exception:
                        plain = _plain_mtext_safe(raw)
                    text = clean_cad_text(plain)
                    placement = entity.dxf.insert
                    height = float(entity.dxf.get("char_height", 2.5) or 2.5)
                    try:
                        rotation = float(entity.get_rotation())
                    except Exception:
                        rotation = float(entity.dxf.get("rotation", 0.0) or 0.0)
                except Exception:
                    continue
                ps_add_text(
                    str(raw),
                    text,
                    "MTEXT",
                    matrix,
                    placement,
                    height,
                    rotation,
                    layer,
                    block_path,
                    source_mode,
                )
                continue

            if entity_type == "INSERT":
                try:
                    name = str(entity.dxf.name)
                except Exception:
                    continue
                try:
                    ins = matrix.transform(entity.dxf.insert)
                    wx, wy = float(ins.x), float(ins.y)
                    if in_frame_clip(wx, wy):
                        nx, ny = normalize_point(wx, wy)
                        insert_blocks.append(DwgInsertRef(name=name, nx=nx, ny=ny, layer=layer))
                except Exception:
                    pass
                for attrib in getattr(entity, "attribs", []) or []:
                    try:
                        attrib_layer = _resolve_layer(attrib, layer)
                        if _is_layer_disabled(attrib_layer, off_frozen):
                            continue
                        raw = attrib.dxf.get("text", "") or ""
                        text = clean_cad_text(raw)
                        _, p1, p2 = attrib.get_placement()
                        placement = p2 if p2 is not None else p1
                        height = float(attrib.dxf.get("height", 2.5) or 2.5)
                        rotation = float(attrib.dxf.get("rotation", 0.0) or 0.0)
                    except Exception:
                        continue
                    ps_add_text(
                        str(raw),
                        text,
                        "ATTRIB",
                        matrix,
                        placement,
                        height,
                        rotation,
                        attrib_layer,
                        _join_block_path(block_path, name),
                        source_mode,
                    )
                child_block = doc.blocks.get(name)
                if child_block is None or _is_xref_block(child_block):
                    continue
                child_matrix = _safe_matrix(entity)
                if child_matrix is None:
                    continue
                try:
                    combined = child_matrix @ matrix
                except Exception:
                    continue
                walk_paper(
                    child_block,
                    combined,
                    depth + 1,
                    layer,
                    _join_block_path(block_path, name),
                    source_mode,
                )
                continue

            if entity_type == "DIMENSION":
                try:
                    raw_text = str(entity.dxf.get("text", "") or "").strip()
                except Exception:
                    raw_text = ""
                measured = _safe_dimension_measurement(entity)
                try:
                    geom_name = str(entity.dxf.get("geometry", "") or "")
                except Exception:
                    geom_name = ""
                geometry_block = doc.blocks.get(geom_name) if geom_name else None
                display_text = ""
                world_point: Optional[Tuple[float, float]] = None
                if geometry_block is not None and not _is_xref_block(geometry_block):
                    display_text, wx, wy = _find_dimension_geometry_text(
                        doc, geometry_block, matrix, off_frozen
                    )
                    if wx is not None and wy is not None:
                        world_point = (wx, wy)
                if not display_text:
                    if raw_text and raw_text != "<>":
                        display_text = clean_cad_text(
                            _plain_mtext_safe(
                                raw_text.replace("<>", _format_measurement(measured))
                            )
                        )
                    else:
                        display_text = _format_measurement(measured)
                if world_point is None:
                    for attr_name in ("defpoint", "text_midpoint", "insert"):
                        try:
                            candidate = entity.dxf.get(attr_name, None)
                        except Exception:
                            candidate = None
                        if candidate is not None:
                            try:
                                transformed = matrix.transform(candidate)
                                world_point = (float(transformed.x), float(transformed.y))
                                break
                            except Exception:
                                continue
                if world_point is not None:
                    wx, wy = float(world_point[0]), float(world_point[1])
                    if in_frame_clip(wx, wy):
                        nx, ny = normalize_point(wx, wy)
                        dimensions.append(
                            DwgDimensionAtom(
                                raw_text=raw_text,
                                display_text=display_text,
                                measured_value=measured,
                                nx=nx,
                                ny=ny,
                                layer=layer,
                                block_path=block_path,
                            )
                        )
                    else:
                        off_sheet_entity_count += 1
                if geometry_block is not None and not _is_xref_block(geometry_block):
                    walk_paper(
                        geometry_block,
                        matrix,
                        depth + 1,
                        layer,
                        _join_block_path(block_path, geom_name),
                        "DIM",
                    )
                continue

            if entity_type == "ACAD_TABLE":
                block_name = ""
                for attr_name in ("geometry", "block_name"):
                    try:
                        if entity.dxf.hasattr(attr_name):
                            val = entity.dxf.get(attr_name, None)
                            if val:
                                block_name = str(val)
                                break
                    except Exception:
                        continue
                table_block = doc.blocks.get(block_name) if block_name else None
                if table_block is not None and not _is_xref_block(table_block):
                    table_matrix = matrix
                    try:
                        insert = entity.dxf.get("insert", None)
                        if insert is not None:
                            table_matrix = Matrix44.translate(
                                float(insert.x), float(insert.y), float(insert.z)
                            ) @ matrix
                    except Exception:
                        table_matrix = matrix
                    walk_paper(
                        table_block,
                        table_matrix,
                        depth + 1,
                        layer,
                        _join_block_path(block_path, block_name),
                        "ACAD_TABLE",
                    )
                continue

            if entity_type in ("MULTILEADER", "MLEADER"):
                raw, local_pos, extra = _mleader_position(entity)
                if not raw:
                    continue
                rotation, height = extra if extra is not None else (0.0, 2.5)
                ps_add_text(
                    str(raw),
                    clean_cad_text(_plain_mtext_safe(raw)),
                    "MLEADER",
                    matrix,
                    local_pos,
                    height,
                    rotation,
                    layer,
                    block_path,
                    source_mode,
                )
                continue

            if entity_type == "LINE":
                try:
                    start = matrix.transform(entity.dxf.start)
                    end = matrix.transform(entity.dxf.end)
                    emitted = ps_emit_segment(
                        float(start.x), float(start.y), float(end.x), float(end.y), layer
                    )
                except Exception:
                    emitted = False
                if not emitted:
                    off_sheet_entity_count += 1
                continue

            if entity_type == "LWPOLYLINE":
                try:
                    raw_points = list(entity.get_points("xyseb"))
                except Exception:
                    continue
                transformed: List[Tuple[float, float]] = []
                try:
                    for point in raw_points:
                        world = matrix.transform(Vec3(float(point[0]), float(point[1]), 0.0))
                        transformed.append((float(world.x), float(world.y)))
                except Exception:
                    continue
                if not transformed:
                    continue
                is_closed = bool(getattr(entity, "closed", False))
                seg_pairs = [(transformed[i], transformed[i + 1]) for i in range(len(transformed) - 1)]
                if is_closed and len(transformed) >= 2 and (len(transformed) == 2 or transformed[0] != transformed[-1]):
                    seg_pairs.append((transformed[-1], transformed[0]))
                any_emitted = False
                for p0, p1 in seg_pairs:
                    if ps_emit_segment(p0[0], p0[1], p1[0], p1[1], layer):
                        any_emitted = True
                if not any_emitted and seg_pairs:
                    off_sheet_entity_count += 1
                if _is_revcloud_lwpolyline(raw_points, layer):
                    xs = [pt[0] for pt in transformed]
                    ys = [pt[1] for pt in transformed]
                    min_x, max_x, min_y, max_y = min(xs), max(xs), min(ys), max(ys)
                    if frame_clip[0] <= min_x and max_x <= frame_clip[2] and frame_clip[1] <= min_y and max_y <= frame_clip[3]:
                        nx0, ny0 = normalize_point(min_x, max_y)
                        nx1, ny1 = normalize_point(max_x, min_y)
                        revclouds.append(
                            DwgRevCloudPoly(
                                rect_norm=(min(nx0, nx1), min(ny0, ny1), max(nx0, nx1), max(ny0, ny1)),
                                layer=layer,
                            )
                        )
                continue

            if entity_type == "POLYLINE":
                try:
                    transformed = [
                        (float(w.x), float(w.y))
                        for pt in entity.points()
                        for w in [matrix.transform(pt)]
                    ]
                except Exception:
                    continue
                if not transformed:
                    continue
                is_closed = bool(getattr(entity, "is_closed", False))
                seg_pairs = [(transformed[i], transformed[i + 1]) for i in range(len(transformed) - 1)]
                if is_closed and len(transformed) >= 2 and transformed[0] != transformed[-1]:
                    seg_pairs.append((transformed[-1], transformed[0]))
                any_emitted = False
                for p0, p1 in seg_pairs:
                    if ps_emit_segment(p0[0], p0[1], p1[0], p1[1], layer):
                        any_emitted = True
                if not any_emitted and seg_pairs:
                    off_sheet_entity_count += 1
                continue

            if entity_type in ("CIRCLE", "ARC"):
                try:
                    center = Vec3(entity.dxf.center)
                    radius = float(entity.dxf.radius)
                    cw = matrix.transform(center)
                    cx, cy = float(cw.x), float(cw.y)
                    rx_vec = matrix.transform(Vec3(center.x + radius, center.y, center.z)) - cw
                    ry_vec = matrix.transform(Vec3(center.x, center.y + radius, center.z)) - cw
                    r_world = max(
                        math.hypot(float(rx_vec.x), float(rx_vec.y)),
                        math.hypot(float(ry_vec.x), float(ry_vec.y)),
                    )
                except Exception:
                    continue
                if not math.isfinite(radius) or radius <= 0.0 or not math.isfinite(r_world) or r_world <= 0.0:
                    continue
                if (
                    cx + r_world < frame_clip[0]
                    or cx - r_world > frame_clip[2]
                    or cy + r_world < frame_clip[1]
                    or cy - r_world > frame_clip[3]
                ):
                    off_sheet_entity_count += 1
                    continue
                if entity_type == "CIRCLE":
                    start_angle, sweep, segments = 0.0, 360.0, 12
                else:
                    start_angle = float(entity.dxf.start_angle)
                    end_angle = float(entity.dxf.end_angle)
                    if end_angle <= start_angle:
                        end_angle += 360.0
                    sweep, segments = end_angle - start_angle, 8
                sample_points: List[Tuple[float, float]] = []
                for index in range(segments + 1):
                    angle = math.radians(start_angle + sweep * (index / segments))
                    lp = Vec3(
                        center.x + radius * math.cos(angle),
                        center.y + radius * math.sin(angle),
                        center.z,
                    )
                    try:
                        w = matrix.transform(lp)
                        sample_points.append((float(w.x), float(w.y)))
                    except Exception:
                        continue
                any_emitted = False
                for index in range(len(sample_points) - 1):
                    if ps_emit_segment(
                        sample_points[index][0],
                        sample_points[index][1],
                        sample_points[index + 1][0],
                        sample_points[index + 1][1],
                        layer,
                    ):
                        any_emitted = True
                if not any_emitted:
                    off_sheet_entity_count += 1
                continue

            if entity_type in RASTER_ENTITY_TYPES:
                raster_underlay_count += 1
                continue

            if entity_type == "WIPEOUT":
                try:
                    boundary = entity.boundary_path_wcs()
                except Exception:
                    boundary = None
                if not boundary:
                    continue
                xs, ys = [], []
                for pt in boundary:
                    try:
                        w = matrix.transform(pt)
                        xs.append(float(w.x))
                        ys.append(float(w.y))
                    except Exception:
                        continue
                if not xs or not ys:
                    continue
                nx0, ny0 = normalize_point(min(xs), max(ys))
                nx1, ny1 = normalize_point(max(xs), min(ys))
                ps_wipeouts.append(
                    (
                        len(text_atoms),
                        (min(nx0, nx1), min(ny0, ny1), max(nx0, nx1), max(ny0, ny1)),
                    )
                )
                continue

    walk_paper(layout, Matrix44(), 0, "0", "", None)
    for later_idx, (wx0, wy0, wx1, wy1) in ps_wipeouts:
        limit = min(later_idx, len(text_atoms))
        for atom in text_atoms[:limit]:
            if atom.occluded_by_wipeout:
                continue
            if wx0 < atom.nx < wx1 and wy0 < atom.ny < wy1:
                atom.occluded_by_wipeout = True

    in_frame_texts = [
        atom for atom in text_atoms if atom.in_frame and not atom.occluded_by_wipeout
    ]
    health_warnings: List[str] = []
    exploded_or_raster = len(in_frame_texts) < 15 and (
        len(lines) > 500 or raster_underlay_count > 0
    )
    if exploded_or_raster:
        health_warnings.append(
            "Low readable text count "
            f"({len(in_frame_texts)}) with {len(lines)} vector segment(s) and "
            f"{raster_underlay_count} raster underlay(s); possible exploded text or raster content."
        )
    if unresolved_xrefs:
        health_warnings.append(
            "Unresolved external reference(s): " + ", ".join(unresolved_xrefs)
        )
    if frame_source == "BORDER_FALLBACK":
        health_warnings.append(
            "Sheet border frame was not detected; using 2nd-98th percentile fallback bounds."
        )
    if node_cap_reached:
        health_warnings.append(f"Entity traversal stopped at node_cap={node_cap_limit}.")
    if max_depth_exceeded:
        health_warnings.append(f"Block traversal stopped beyond max_depth={max_depth_limit}.")

    if exploded_or_raster:
        health_status = "EXPLODED_OR_RASTER_UNREADABLE"
    elif unresolved_xrefs:
        health_status = "UNRESOLVED_XREF"
    elif frame_source == "BORDER_FALLBACK":
        health_status = "BORDER_FALLBACK"
    else:
        health_status = "HEALTHY"

    try:
        raw_units = doc.header.get("$INSUNITS", None)
        insunits = int(raw_units) if raw_units is not None else None
    except Exception:
        insunits = None
    try:
        dwg_version = str(doc.dxfversion) if doc.dxfversion else None
    except Exception:
        dwg_version = None

    return FlattenedDwgSheet(
        dxf_path=str(path),
        dwg_version=dwg_version,
        insunits=insunits,
        layout_names=[str(layout_name)],
        frame_bbox=frame_bbox,
        frame_source=frame_source,
        text_atoms=text_atoms,
        paper_space_texts=[],
        lines=lines,
        dimensions=dimensions,
        insert_blocks=insert_blocks,
        revclouds=revclouds,
        off_sheet_entity_count=off_sheet_entity_count,
        raster_underlay_count=raster_underlay_count,
        unresolved_xrefs=unresolved_xrefs,
        health_status=health_status,
        health_warnings=health_warnings,
    )


def flatten_dxf_layouts(
    dxf_path: Path,
    layout_names: Sequence[str],
    max_depth: int = 8,
    node_cap: int = 250_000,
) -> Dict[str, FlattenedDwgSheet]:
    """Open a multi-layout DXF once and flatten each requested layout using a shared cache."""
    path = Path(dxf_path)
    doc = ezdxf.readfile(str(path))
    try:
        off_frozen = {
            str(layer.dxf.name).upper()
            for layer in doc.layers
            if layer.is_off() or layer.is_frozen()
        }
    except Exception:
        off_frozen = set()
    unresolved_xrefs = _collect_unresolved_xrefs(doc, path)

    needs_msp_cache = False
    for lname in layout_names:
        lay = doc.layouts.get(lname)
        if lay is not None and _get_active_viewports(lay):
            needs_msp_cache = True
            break

    msp_cache = (
        build_world_model_cache(
            doc,
            off_frozen,
            max_depth=max_depth,
            node_cap=node_cap,
            layout_count=max(1, len(layout_names)),
        )
        if needs_msp_cache
        else None
    )

    out: Dict[str, FlattenedDwgSheet] = {}
    for lname in layout_names:
        out[str(lname)] = flatten_dxf_doc_layout(
            doc,
            path,
            str(lname),
            off_frozen=off_frozen,
            unresolved_xrefs=unresolved_xrefs,
            msp_cache=msp_cache,
            max_depth=max_depth,
            node_cap=node_cap,
        )
    return out
