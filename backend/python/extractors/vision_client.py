import base64
import json
import os
import re
from typing import Any, Callable, Dict, List, Mapping, Optional, Tuple
import urllib.error
from urllib.parse import urlparse
import urllib.request

import cv2
import fitz  # PyMuPDF

from extractors.tokens import parse_numeric_and_unit, render_crop_bgr
from extractors.spec_tables import (
    _infer_unit_from_label,
    _is_valid_g_spec_value,
    _normalize_accel_value,
)
from extractors.callouts_and_msl import DIM_COMPONENT_META
from rule_pack import get_dim_bounds

_ALLOWED_GSHEET_KEYS = frozenset({
    "equipment_number",
    "safety_code",
    "kone_product_type",
    "rated_load",
    "num_persons",
    "rated_speed",
    "accel_rate",
    "travel",
    "floors_stops",
    "car_entrances",
    "door_width",
    "door_height",
    "car_internal_height",
    "car_internal_width",
    "car_internal_depth",
    "car_area",
})

_DIM_KEY_TO_BOUND_CODE: Dict[str, str] = {
    "shaft_headroom_sh": "SH",
    "pit_depth_ph": "PH",
    "car_height_ch": "CH",
    "top_floor_datum_e": "E",
    "top_height_ht": "HT",
    "car_width_bb": "BB",
    "car_depth_dd": "DD",
    "shaft_width_ww": "WW",
    "total_shaft_width_ww": "WW",
    "shaft_depth_wd": "WD",
    "door_clear_width_ll": "LL",
    "door_clear_height_hh": "HH",
    "door_raw_width_lr": "LR",
    "door_raw_height_hr": "HR",
    "car_dbg": "DBG",
    "cwt_dbg": "DBG",
    "guide_rail_dbg": "DBG",
    "travel": "TRAVEL",
}

_ALLOWED_DIM_KEYS = frozenset(set(DIM_COMPONENT_META.keys()) | {"total_shaft_width_ww"})


def _safe_float(val: Any, default: float = 0.0) -> float:
    if isinstance(val, bool) or val is None:
        return default
    try:
        num = float(val)
    except (TypeError, ValueError):
        return default
    return num


def _is_valid_dim_value(ck: str, num_val: Any) -> bool:
    if isinstance(num_val, bool) or not isinstance(num_val, (int, float)):
        return False
    val = float(num_val)
    if val <= 0:
        return False
    if ck == "total_shaft_width_ww":
        return val >= 2000.0
    code = _DIM_KEY_TO_BOUND_CODE.get(ck)
    if not code:
        return True
    bounds = get_dim_bounds()
    rng = bounds.get(code)
    if not rng:
        return True
    lo, hi = rng
    if lo is not None and val < lo:
        return False
    if hi is not None and val > hi:
        return False
    return True

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com"
DEFAULT_GROQ_MODEL = "meta-llama/llama-4-scout-17b-16e-instruct"
DEFAULT_GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions"


def _clean_json_text(raw: str) -> str:
    txt = (raw or "").strip()
    if txt.startswith("```"):
        txt = re.sub(r"^```(?:json)?\s*", "", txt, flags=re.IGNORECASE)
        txt = re.sub(r"\s*```$", "", txt)
    return txt.strip()


def _parse_json_object(raw: str) -> Optional[Dict[str, Any]]:
    cleaned = _clean_json_text(raw)
    if not cleaned:
        return None
    try:
        parsed = json.loads(cleaned)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        m = re.search(r"\{[\s\S]*\}", cleaned)
        if not m:
            return None
        try:
            parsed = json.loads(m.group(0))
            return parsed if isinstance(parsed, dict) else None
        except json.JSONDecodeError:
            return None


def _encode_png_bytes(bgr: Any) -> bytes:
    ok, buf = cv2.imencode(".png", bgr)
    if not ok:
        raise RuntimeError("Failed to encode PNG crop for Vision API")
    return buf.tobytes()


def _http_post_json(
    url: str,
    headers: Dict[str, str],
    payload: Dict[str, Any],
    timeout_s: float,
) -> Dict[str, Any]:
    parsed_url = urlparse(str(url or ""))
    if parsed_url.scheme not in ("http", "https"):
        raise ValueError(f"Unsupported URL scheme for Vision endpoint: {parsed_url.scheme!r}")
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={
            "Content-Type": "application/json",
            "User-Agent": "KONE-Compliance-Tool/1.0",
            **headers,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        raw_body = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw_body)


def _call_gemini(
    api_key: str,
    model: str,
    prompt: str,
    png_bytes: bytes,
    timeout_s: float,
    base_url: str = DEFAULT_GEMINI_BASE_URL,
) -> Optional[Dict[str, Any]]:
    clean_base = base_url.rstrip("/")
    url = f"{clean_base}/v1beta/models/{model}:generateContent"
    b64 = base64.b64encode(png_bytes).decode("ascii")
    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {
                        "inline_data": {
                            "mime_type": "image/png",
                            "data": b64,
                        }
                    },
                ]
            }
        ],
        "generationConfig": {
            "temperature": 0,
            "responseMimeType": "application/json",
        },
    }
    resp = _http_post_json(
        url,
        headers={"x-goog-api-key": api_key},
        payload=payload,
        timeout_s=timeout_s,
    )
    candidates = resp.get("candidates") or []
    if not candidates:
        return None
    parts = ((candidates[0].get("content") or {}).get("parts") or [])
    text = "".join(str(p.get("text") or "") for p in parts if isinstance(p, dict))
    return _parse_json_object(text)


def _call_openai_compatible(
    endpoint: str,
    api_key: str,
    model: str,
    prompt: str,
    png_bytes: bytes,
    timeout_s: float,
) -> Optional[Dict[str, Any]]:
    b64 = base64.b64encode(png_bytes).decode("ascii")
    headers: Dict[str, str] = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    payload = {
        "model": model,
        "temperature": 0,
        "max_tokens": 1800,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {
                        "type": "image_url",
                        "image_url": {"url": f"data:image/png;base64,{b64}"},
                    },
                ],
            }
        ],
    }
    resp = _http_post_json(endpoint, headers=headers, payload=payload, timeout_s=timeout_s)
    choices = resp.get("choices") or []
    if not choices:
        return None
    content = (choices[0].get("message") or {}).get("content")
    if isinstance(content, list):
        text = "".join(str(item.get("text") or "") for item in content if isinstance(item, dict))
    else:
        text = str(content or "")
    return _parse_json_object(text)


def resolve_vision_config(env: Optional[Mapping[str, str]] = None) -> Dict[str, Any]:
    src = os.environ if env is None else env
    offline_strict = str(src.get("OFFLINE_STRICT") or "").strip().lower() != "false"
    mode_raw = str(src.get("GAD_VISION_MODE") or "auto").strip().lower()
    if offline_strict or mode_raw in {"off", "offline", "offline_only", "disabled"}:
        return {
            "enabled": False,
            "mode": "offline_only",
            "primary": "none",
            "fallback": None,
            "chain": [],
            "maxCalls": 0,
            "timeoutS": 30.0,
        }

    primary_pref = str(src.get("GAD_VISION_PRIMARY") or "gemini").strip().lower()
    fallback_raw = str(src.get("GAD_VISION_FALLBACK") or "").strip().lower()
    fallback_disabled = fallback_raw == "none"
    fallback_pref = "" if fallback_disabled else (fallback_raw or "groq")

    gemini_key = str(src.get("GEMINI_API_KEY") or "").strip()
    gemini_model = str(src.get("GEMINI_VISION_MODEL") or DEFAULT_GEMINI_MODEL).strip()
    gemini_base = str(src.get("GEMINI_API_BASE_URL") or DEFAULT_GEMINI_BASE_URL).strip()

    groq_key = str(src.get("GROQ_API_KEY") or "").strip()
    groq_model = str(src.get("GROQ_VISION_MODEL") or DEFAULT_GROQ_MODEL).strip()
    groq_endpoint = str(src.get("GROQ_VISION_ENDPOINT") or DEFAULT_GROQ_ENDPOINT).strip()

    custom_endpoint = str(src.get("GAD_VISION_ENDPOINT") or "").strip()
    custom_key = str(src.get("GAD_VISION_API_KEY") or "").strip()
    custom_model = str(src.get("GAD_VISION_MODEL") or "").strip()

    available: Dict[str, Dict[str, Any]] = {}
    if gemini_key:
        available["gemini"] = {
            "name": "gemini",
            "kind": "gemini",
            "apiKey": gemini_key,
            "model": gemini_model,
            "baseUrl": gemini_base,
        }
    if groq_key:
        available["groq"] = {
            "name": "groq",
            "kind": "openai_compatible",
            "apiKey": groq_key,
            "model": groq_model,
            "endpoint": groq_endpoint,
        }
    if custom_endpoint:
        ep_name = "ollama" if "11434" in custom_endpoint or "ollama" in custom_endpoint.lower() else "openai_compatible"
        available["openai_compatible"] = {
            "name": ep_name,
            "kind": "openai_compatible",
            "apiKey": custom_key,
            "model": custom_model or "qwen2.5vl:3b",
            "endpoint": custom_endpoint,
        }
        available["ollama"] = available["openai_compatible"]

    ordered_names: List[str] = []
    if primary_pref and primary_pref != "none" and primary_pref in available:
        ordered_names.append(primary_pref)
    if not fallback_disabled:
        for candidate in (fallback_pref, "gemini", "groq", "openai_compatible"):
            if candidate and candidate != "none" and candidate in available:
                if candidate not in ordered_names:
                    ordered_names.append(candidate)
    elif not ordered_names and primary_pref == "auto":
        for candidate in ("gemini", "groq", "openai_compatible"):
            if candidate in available:
                ordered_names.append(candidate)
                break

    chain: List[Dict[str, Any]] = []
    seen_endpoints: set[Tuple[str, str, str]] = set()
    for name in ordered_names:
        spec = available[name]
        sig = (spec["kind"], spec.get("endpoint") or spec.get("baseUrl") or "", spec["model"])
        if sig in seen_endpoints:
            continue
        seen_endpoints.add(sig)
        chain.append(spec)

    if not chain:
        return {
            "enabled": False,
            "mode": "offline_only",
            "primary": "none",
            "fallback": None,
            "chain": [],
            "maxCalls": 0,
            "timeoutS": 30.0,
        }

    try:
        max_calls = max(0, int(src.get("GAD_VISION_MAX_CALLS_PER_RUN") or "40"))
    except ValueError:
        max_calls = 40
    try:
        timeout_ms = max(2000, int(src.get("GAD_VISION_TIMEOUT_MS") or "30000"))
    except ValueError:
        timeout_ms = 30000

    return {
        "enabled": max_calls > 0,
        "mode": "hybrid" if max_calls > 0 else "offline_only",
        "primary": chain[0]["name"],
        "fallback": chain[1]["name"] if len(chain) > 1 else None,
        "chain": chain,
        "maxCalls": max_calls,
        "timeoutS": timeout_ms / 1000.0,
    }


class VisionClient:
    """Budgeted, failover-capable Vision JSON client using Python stdlib only."""

    def __init__(self, config: Dict[str, Any]) -> None:
        self.config = config
        self.enabled: bool = bool(config.get("enabled"))
        self.chain: List[Dict[str, Any]] = list(config.get("chain") or [])
        self.max_calls: int = int(config.get("maxCalls") or 0)
        self.timeout_s: float = float(config.get("timeoutS") or 30.0)
        self.calls_used: int = 0

    def remaining_budget(self) -> int:
        return max(0, self.max_calls - self.calls_used)

    def call_json(self, prompt: str, png_bytes: bytes) -> Optional[Dict[str, Any]]:
        if not self.enabled or not self.chain or self.calls_used >= self.max_calls:
            return None
        self.calls_used += 1
        for provider in self.chain:
            try:
                if provider["kind"] == "gemini":
                    res = _call_gemini(
                        api_key=provider["apiKey"],
                        model=provider["model"],
                        prompt=prompt,
                        png_bytes=png_bytes,
                        timeout_s=self.timeout_s,
                        base_url=provider.get("baseUrl") or DEFAULT_GEMINI_BASE_URL,
                    )
                else:
                    res = _call_openai_compatible(
                        endpoint=provider["endpoint"],
                        api_key=provider["apiKey"],
                        model=provider["model"],
                        prompt=prompt,
                        png_bytes=png_bytes,
                        timeout_s=self.timeout_s,
                    )
                if res is not None:
                    return res
            except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError, json.JSONDecodeError, ValueError):
                continue
        return None


def _pad_norm_box(
    rect: List[float], pad_frac_x: float = 0.08, pad_frac_y: float = 0.08
) -> Tuple[float, float, float, float]:
    x0, y0, x1, y1 = rect
    w = max(x1 - x0, 0.03)
    h = max(y1 - y0, 0.03)
    px = max(pad_frac_x, w * 0.5)
    py = max(pad_frac_y, h * 0.5)
    return (
        max(0.0, x0 - px),
        max(0.0, y0 - py),
        min(1.0, x1 + px),
        min(1.0, y1 + py),
    )


def _norm_compare_str(val: str) -> str:
    return re.sub(r"[^a-z0-9.]", "", str(val or "").lower())


def transcribe_markup_crops(
    page: fitz.Page,
    rotation_deg: int,
    skew_deg: float,
    visual_markups: List[Dict[str, Any]],
    default_elevators: List[str],
    client: Optional[VisionClient],
) -> List[Dict[str, Any]]:
    if not client or not client.enabled or not visual_markups:
        return visual_markups

    kept: List[Dict[str, Any]] = []
    lifts_hint = ", ".join(default_elevators) if default_elevators else "unknown"
    prompt = (
        "You are inspecting a cropped region from an elevator GAD engineering drawing "
        f"(page lifts: {lifts_hint}). "
        "Transcribe ANY handwritten pen note, red/blue/purple/green markup, strike-out, arrow, "
        "circled value change, or elevator swap visible in this crop. "
        "Reply ONLY with valid JSON matching this schema:\n"
        '{"isNoiseOrStamp": boolean, "markupAction": "OVERRIDE"|"STRIKEOUT"|"SWAP_LIFT"|"NOTE"|"STAMP", '
        '"printedText": string|null, "revisedText": string|null, "fullNote": string|null, '
        '"affectedParameter": string|null, "affectedElevators": [string], "confidence": number}'
    )

    for mk in visual_markups:
        if client.remaining_budget() <= 0:
            kept.append(mk)
            continue
        padded = _pad_norm_box(mk["rectNorm"])
        try:
            bgr = render_crop_bgr(page, padded, rotation_deg, skew_deg, scale=3.2, max_side=1400)
            png_bytes = _encode_png_bytes(bgr)
        except Exception:
            kept.append(mk)
            continue

        parsed = client.call_json(prompt, png_bytes)
        if not parsed:
            kept.append(mk)
            continue

        conf = _safe_float(parsed.get("confidence"), 0.0)
        if parsed.get("isNoiseOrStamp") is True and conf >= 0.80:
            continue

        mk["visionTranscription"] = (
            str(parsed.get("fullNote") or parsed.get("revisedText") or "").strip() or None
        )
        mk["markupAction"] = str(parsed.get("markupAction") or "NOTE").strip().upper()
        mk["printedText"] = (
            str(parsed["printedText"]).strip() if parsed.get("printedText") else None
        )
        mk["revisedText"] = (
            str(parsed["revisedText"]).strip() if parsed.get("revisedText") else None
        )
        aff_lifts = parsed.get("affectedElevators")
        if isinstance(aff_lifts, list):
            mk["affectedElevators"] = [
                str(e).strip().upper() for e in aff_lifts if str(e).strip()
            ]
        mk["confidence"] = round(max(0.0, min(1.0, conf)), 3)
        mk["source"] = "VISION_API"
        kept.append(mk)

    return kept


def verify_and_recover_gsheet_specs(
    page: fitz.Page,
    rotation_deg: int,
    skew_deg: float,
    table_box: Tuple[float, float, float, float],
    existing_specs: List[Dict[str, Any]],
    default_elevators: List[str],
    page_number: int,
    client: Optional[VisionClient],
    has_ink_overlap: bool = False,
) -> List[Dict[str, Any]]:
    if not client or not client.enabled or client.remaining_budget() <= 0:
        return existing_specs

    has_needs_verify = any(s.get("verificationStatus") == "NEEDS_VERIFICATION" for s in existing_specs)
    seen_lifts = {
        e for s in existing_specs for e in (s.get("elevatorScope") or []) if str(e).strip()
    }
    missing_cols = len(default_elevators) > 1 and len(seen_lifts) < len(default_elevators)
    if len(existing_specs) >= 12 and not has_needs_verify and not missing_cols:
        return existing_specs

    prompt = (
        "Read this elevator TECHNICAL SPECIFICATION table crop carefully. "
        "Extract ALL elevator column headers (e.g. A1, A2, FL1, PL1) and every core row using canonical keys: "
        "equipment_number, safety_code, kone_product_type, rated_load, num_persons, rated_speed, accel_rate, "
        "travel, floors_stops, car_entrances, door_width, door_height, car_internal_height, car_internal_width, "
        "car_internal_depth, car_area. Do NOT invent values for blank cells. Separate printedValue from any "
        "handwrittenOverride. Reply ONLY with JSON:\n"
        '{"elevators":[string],"specs":[{"elevatorId":string,"canonicalKey":string,"rawValue":string,'
        '"printedValue":string|null,"handwrittenOverride":string|null}]}'
    )
    try:
        bgr = render_crop_bgr(page, table_box, rotation_deg, skew_deg, scale=3.6, max_side=2200)
        png_bytes = _encode_png_bytes(bgr)
    except Exception:
        return existing_specs

    parsed = client.call_json(prompt, png_bytes)
    if not parsed or not isinstance(parsed.get("specs"), list):
        return existing_specs

    by_key_lift: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for entry in existing_specs:
        ck = str(entry.get("canonicalKey") or "")
        for lid in entry.get("elevatorScope") or [""]:
            by_key_lift[(ck, str(lid).strip().upper())] = entry

    out = list(existing_specs)
    for item in parsed["specs"]:
        if not isinstance(item, dict):
            continue
        ck = str(item.get("canonicalKey") or "").strip()
        lid = str(item.get("elevatorId") or (default_elevators[0] if default_elevators else "")).strip().upper()
        raw_val = str(item.get("rawValue") or item.get("printedValue") or "").strip()
        hw_ovr = str(item.get("handwrittenOverride") or "").strip() or None
        if not ck or ck not in _ALLOWED_GSHEET_KEYS or not raw_val:
            continue
        if ck == "accel_rate":
            raw_val, _ = _normalize_accel_value(raw_val)
        num_val, unit = parse_numeric_and_unit(raw_val)
        unit = _infer_unit_from_label(ck, ck.replace("_", " "), unit)
        if not _is_valid_g_spec_value(ck, ck.replace("_", " "), raw_val, num_val, unit):
            continue

        existing = by_key_lift.get((ck, lid))
        if existing is None:
            has_hw_diff = bool(
                hw_ovr
                and _norm_compare_str(hw_ovr)
                != _norm_compare_str(str(item.get("printedValue") or raw_val))
            )
            new_entry: Dict[str, Any] = {
                "parameterName": ck.replace("_", " ").title(),
                "canonicalKey": ck,
                "elevatorScope": [lid] if lid else list(default_elevators),
                "rawValue": raw_val,
                "numericValue": num_val,
                "unit": unit,
                "sourcePage": page_number,
                "sourceRegion": "SPEC_TABLE",
                "sourceView": "TECH_SPEC_TABLE",
                "extractionMethod": "HYBRID",
                "confidence": 0.90,
                "verificationStatus": "NEEDS_VERIFICATION" if (hw_ovr or has_ink_overlap) else "VERIFIED",
                "verificationNote": (
                    f"Handwritten override detected: {hw_ovr}" if hw_ovr else "Recovered via Vision cross-check"
                ),
            }
            if has_hw_diff:
                new_entry["markupLocked"] = True
                new_entry["alternateValues"] = [hw_ovr]
            elif has_ink_overlap:
                new_entry["markupLocked"] = True
            out.append(new_entry)
            by_key_lift[(ck, lid)] = new_entry
            continue

        if hw_ovr and _norm_compare_str(hw_ovr) != _norm_compare_str(str(item.get("printedValue") or raw_val)):
            existing["verificationStatus"] = "NEEDS_VERIFICATION"
            existing["markupLocked"] = True
            existing["verificationNote"] = f"Printed '{raw_val}' vs handwritten override '{hw_ovr}'"
            alts = list(existing.get("alternateValues") or [])
            if hw_ovr not in alts:
                alts.append(hw_ovr)
            existing["alternateValues"] = alts
            continue

        if _norm_compare_str(existing.get("rawValue") or "") == _norm_compare_str(raw_val):
            if (
                not has_ink_overlap
                and not existing.get("markupLocked")
                and not existing.get("alternateValues")
            ):
                existing["verificationStatus"] = "VERIFIED"
                existing["confidence"] = max(float(existing.get("confidence") or 0.0), 0.94)
        else:
            prev_val = str(existing.get("rawValue") or "")
            existing["rawValue"] = raw_val
            existing["numericValue"] = num_val
            existing["unit"] = unit
            existing["extractionMethod"] = "HYBRID"
            existing["verificationStatus"] = "NEEDS_VERIFICATION"
            existing["verificationNote"] = "Vision vs Local OCR discrepancy — verify"
            alts = list(existing.get("alternateValues") or [])
            if prev_val and prev_val not in alts:
                alts.append(prev_val)
            existing["alternateValues"] = alts

    return out


def verify_and_recover_dim_view(
    page: fitz.Page,
    rotation_deg: int,
    skew_deg: float,
    existing_dims: List[Dict[str, Any]],
    default_elevators: List[str],
    page_number: int,
    client: Optional[VisionClient],
    has_ink_overlap: bool = False,
) -> List[Dict[str, Any]]:
    if not client or not client.enabled or client.remaining_budget() <= 0:
        return existing_dims

    has_needs_verify = any(d.get("verificationStatus") == "NEEDS_VERIFICATION" for d in existing_dims)
    if len(existing_dims) >= 4 and not has_ink_overlap and not has_needs_verify:
        return existing_dims

    prompt = (
        "Inspect this elevator CAD layout drawing carefully. Extract key structural dimensions in mm. "
        "Distinguish single-car shaft width (shaft_width_ww) from duplex/group Total WW (total_shaft_width_ww), "
        "and car_dbg from cwt_dbg. Allowed keys: shaft_width_ww, total_shaft_width_ww, shaft_depth_wd, "
        "shaft_headroom_sh, pit_depth_ph, car_height_ch, car_width_bb, car_depth_dd, door_clear_width_ll, "
        "door_clear_height_hh, door_raw_width_lr, door_raw_height_hr, car_dbg, cwt_dbg, top_height_ht, "
        "top_floor_datum_e, travel. Separate printedValue from any handwrittenOverride. Reply ONLY with JSON:\n"
        '{"dims":[{"canonicalKey":string,"rawValue":string,"printedValue":string|null,'
        '"handwrittenOverride":string|null,"numericValue":number|null}]}'
    )
    try:
        bgr = render_crop_bgr(page, (0.02, 0.02, 0.98, 0.98), rotation_deg, skew_deg, scale=2.6, max_side=2200)
        png_bytes = _encode_png_bytes(bgr)
    except Exception:
        return existing_dims

    parsed = client.call_json(prompt, png_bytes)
    if not parsed or not isinstance(parsed.get("dims"), list):
        return existing_dims

    by_key_scope: Dict[Tuple[str, Tuple[str, ...]], Dict[str, Any]] = {}
    for d in existing_dims:
        ck = str(d.get("canonicalKey") or "")
        sc = tuple(sorted(str(e).strip().upper() for e in (d.get("elevatorScope") or []) if str(e).strip()))
        if ck and (ck, sc) not in by_key_scope:
            by_key_scope[(ck, sc)] = d

    target_scope = tuple(sorted(str(e).strip().upper() for e in default_elevators if str(e).strip()))
    out = list(existing_dims)
    for item in parsed["dims"]:
        if not isinstance(item, dict):
            continue
        ck = str(item.get("canonicalKey") or "").strip()
        raw_val = str(item.get("rawValue") or item.get("printedValue") or "").strip()
        hw_ovr = str(item.get("handwrittenOverride") or "").strip() or None
        if not ck or ck not in _ALLOWED_DIM_KEYS or not raw_val:
            continue
        num_val = item.get("numericValue")
        if isinstance(num_val, bool) or not isinstance(num_val, (int, float)):
            num_val, _ = parse_numeric_and_unit(raw_val)
        if not _is_valid_dim_value(ck, num_val):
            continue
        pname, comp = DIM_COMPONENT_META.get(
            ck,
            ("Total Duplex/Group Shaft Width (Total WW)", "Group Shaft Well")
            if ck == "total_shaft_width_ww"
            else (ck.replace("_", " ").title(), "General CAD"),
        )
        item_scope_raw = item.get("elevatorId")
        eff_scope = (
            (str(item_scope_raw).strip().upper(),)
            if isinstance(item_scope_raw, str) and item_scope_raw.strip()
            else target_scope
        )
        existing = by_key_scope.get((ck, eff_scope)) or by_key_scope.get((ck, ()))
        if existing is None:
            has_hw_diff = bool(
                hw_ovr
                and _norm_compare_str(hw_ovr)
                != _norm_compare_str(str(item.get("printedValue") or raw_val))
            )
            new_entry: Dict[str, Any] = {
                "parameterName": pname,
                "canonicalKey": ck,
                "component": comp,
                "elevatorScope": list(eff_scope),
                "rawValue": raw_val,
                "numericValue": float(num_val) if num_val is not None else None,
                "unit": "mm",
                "sourcePage": page_number,
                "sourceRegion": "DIMENSION_CALLOUT",
                "sourceView": None,
                "extractionMethod": "HYBRID",
                "confidence": 0.90,
                "verificationStatus": "NEEDS_VERIFICATION" if (hw_ovr or has_ink_overlap) else "VERIFIED",
                "verificationNote": (
                    f"Handwritten override detected: {hw_ovr}" if hw_ovr else "Recovered via Vision cross-check"
                ),
            }
            if has_hw_diff:
                new_entry["markupLocked"] = True
                new_entry["alternateValues"] = [hw_ovr]
            elif has_ink_overlap:
                new_entry["markupLocked"] = True
            out.append(new_entry)
            by_key_scope[(ck, eff_scope)] = new_entry
            continue

        if hw_ovr and _norm_compare_str(hw_ovr) != _norm_compare_str(str(item.get("printedValue") or raw_val)):
            existing["verificationStatus"] = "NEEDS_VERIFICATION"
            existing["markupLocked"] = True
            existing["verificationNote"] = f"Printed '{raw_val}' vs handwritten override '{hw_ovr}'"
            alts = list(existing.get("alternateValues") or [])
            if hw_ovr not in alts:
                alts.append(hw_ovr)
            existing["alternateValues"] = alts
            continue

        if existing.get("numericValue") is not None and num_val is not None:
            if abs(float(existing["numericValue"]) - float(num_val)) <= 1e-3:
                if (
                    not has_ink_overlap
                    and not existing.get("markupLocked")
                    and not existing.get("alternateValues")
                ):
                    existing["verificationStatus"] = "VERIFIED"
                    existing["confidence"] = max(float(existing.get("confidence") or 0.0), 0.94)
            else:
                prev_val = str(existing.get("rawValue") or "")
                existing["rawValue"] = raw_val
                existing["numericValue"] = float(num_val)
                existing["extractionMethod"] = "HYBRID"
                existing["verificationStatus"] = "NEEDS_VERIFICATION"
                existing["verificationNote"] = "Vision vs Local OCR discrepancy — verify"
                alts = list(existing.get("alternateValues") or [])
                if prev_val and prev_val not in alts:
                    alts.append(prev_val)
                existing["alternateValues"] = alts

    return out
