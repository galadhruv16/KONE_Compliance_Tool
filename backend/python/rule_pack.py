import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

_RULE_PACK_PATH = Path(__file__).resolve().parent.parent / "rules" / "gad-rules.v1.json"

_REQUIRED_KEYS = (
    "version",
    "gSheetSpecRules",
    "gSheetBounds",
    "dimBounds",
    "dimComponentMeta",
    "descItemMatchers",
    "supplyLineImpactKeys",
    "bomImpactPattern",
    "localPositionPattern",
    "crossSheetPointerPattern",
    "viewSignatures",
    "coverPageExclusions",
)

_VALID_SHEET_CATEGORIES = frozenset(
    {
        "G_SHEET",
        "I_SHEET",
        "LAYOUT_A_SHEET",
        "LAYOUT_B_SHEET",
        "FLOOR_CHART",
        "LANDING_DRAWING",
        "CAR_INTERIOR_DRAWING",
        "COP_DRAWING",
        "UNKNOWN_NEEDS_REVIEW",
    }
)

_VALID_SUB_VIEW_TAGS = frozenset(
    {
        "TECH_SPEC_TABLE",
        "CAR_SHAFT_SECTION",
        "CAR_SHAFT_PLAN",
        "LIFT_SECTION_VIEW",
        "MACHINE_ROOM_PLAN",
        "SHAFT_OVERVIEW",
        "HOOK_TERRACE_PLAN",
        "AUTHORITY_CLEARANCE_TABLE",
        "BUILDER_PIT_FORCES",
        "BUILDER_GUIDE_RAILS",
        "REACTION_LOADS_MR",
        "REACTION_LOADS_PIT",
        "LANDING_OPENING_VIEW",
        "FLOOR_CHART_SCHEDULE",
        "CAR_INTERIOR_ITEMS",
        "COP_PANEL_VIEW",
        "BRACKET_DETAIL",
    }
)


def _validate_regex_list(items: Any, field_name: str, require_non_empty: bool = True) -> None:
    if not isinstance(items, list) or (require_non_empty and not items):
        raise ValueError(f"GAD rule pack '{field_name}' must be a non-empty list.")
    for idx, raw_pat in enumerate(items):
        if not isinstance(raw_pat, str) or not raw_pat.strip():
            raise ValueError(f"GAD rule pack '{field_name}[{idx}]' must be a non-empty string.")
        try:
            re.compile(raw_pat, re.IGNORECASE)
        except re.error as exc:
            raise ValueError(f"GAD rule pack '{field_name}[{idx}]' is an invalid regex: {exc}") from exc


def validate_rule_pack(data: Any) -> Dict[str, Any]:
    """Validate required top-level structure and types for a GAD rule pack JSON payload."""
    if not isinstance(data, dict):
        raise ValueError("GAD rule pack root must be a JSON object.")
    missing = [key for key in _REQUIRED_KEYS if key not in data]
    if missing:
        raise ValueError(f"GAD rule pack missing required keys: {', '.join(missing)}")
    if not isinstance(data["version"], str) or not data["version"].strip():
        raise ValueError("GAD rule pack 'version' must be a non-empty string.")
    if not isinstance(data["gSheetSpecRules"], list) or not data["gSheetSpecRules"]:
        raise ValueError("GAD rule pack 'gSheetSpecRules' must be a non-empty list.")
    if not isinstance(data["gSheetBounds"], dict) or not isinstance(data["dimBounds"], dict):
        raise ValueError("GAD rule pack bounds fields must be JSON objects.")
    for field_name in ("gSheetBounds", "dimBounds"):
        for bound_key, pair in data[field_name].items():
            if not isinstance(pair, (list, tuple)) or len(pair) != 2 or pair[0] is None:
                raise ValueError(f"GAD rule pack {field_name}.{bound_key} must be a 2-element [min, max|null] tuple.")
            if pair[1] is not None and float(pair[0]) > float(pair[1]):
                raise ValueError(f"GAD rule pack {field_name}.{bound_key} lower bound cannot exceed upper bound.")
    if not isinstance(data["dimComponentMeta"], dict):
        raise ValueError("GAD rule pack 'dimComponentMeta' must be a JSON object.")
    if not isinstance(data["descItemMatchers"], list) or not data["descItemMatchers"]:
        raise ValueError("GAD rule pack 'descItemMatchers' must be a non-empty list.")
    if not isinstance(data["supplyLineImpactKeys"], list) or not data["supplyLineImpactKeys"]:
        raise ValueError("GAD rule pack 'supplyLineImpactKeys' must be a non-empty list.")
    for pat_key in ("bomImpactPattern", "localPositionPattern", "crossSheetPointerPattern"):
        if not isinstance(data[pat_key], str) or not data[pat_key]:
            raise ValueError(f"GAD rule pack '{pat_key}' must be a non-empty string.")

    view_sigs = data["viewSignatures"]
    if not isinstance(view_sigs, dict) or not view_sigs:
        raise ValueError("GAD rule pack 'viewSignatures' must be a non-empty JSON object.")
    unknown_views = set(view_sigs.keys()) - _VALID_SUB_VIEW_TAGS
    if unknown_views:
        raise ValueError(f"GAD rule pack 'viewSignatures' contains unknown tags: {', '.join(sorted(unknown_views))}")
    missing_views = _VALID_SUB_VIEW_TAGS - set(view_sigs.keys())
    if missing_views:
        raise ValueError(f"GAD rule pack 'viewSignatures' missing canonical tags: {', '.join(sorted(missing_views))}")
    for tag, sig in view_sigs.items():
        if not isinstance(sig, dict):
            raise ValueError(f"GAD rule pack viewSignatures.{tag} must be a JSON object.")
        _validate_regex_list(sig.get("patterns"), f"viewSignatures.{tag}.patterns", require_non_empty=True)
        excl = sig.get("excludePatterns", [])
        _validate_regex_list(excl, f"viewSignatures.{tag}.excludePatterns", require_non_empty=False)
        cat = sig.get("categoryAffinity")
        if not isinstance(cat, str) or cat not in _VALID_SHEET_CATEGORIES:
            raise ValueError(f"GAD rule pack viewSignatures.{tag}.categoryAffinity is invalid: {cat!r}")
        weight = sig.get("weight")
        if isinstance(weight, bool) or not isinstance(weight, (int, float)) or float(weight) <= 0:
            raise ValueError(f"GAD rule pack viewSignatures.{tag}.weight must be a positive number.")
        min_hits = sig.get("minHits", 1)
        if isinstance(min_hits, bool) or not isinstance(min_hits, int) or min_hits < 1:
            raise ValueError(f"GAD rule pack viewSignatures.{tag}.minHits must be a positive integer.")

    _validate_regex_list(data["coverPageExclusions"], "coverPageExclusions", require_non_empty=True)
    return data


@lru_cache(maxsize=1)
def load_rule_pack() -> Dict[str, Any]:
    """Load, validate, and cache the shared versioned GAD rule pack."""
    if not _RULE_PACK_PATH.exists():
        raise ValueError(f"GAD rule pack not found at {_RULE_PACK_PATH}")
    raw = json.loads(_RULE_PACK_PATH.read_text(encoding="utf-8"))
    return validate_rule_pack(raw)


def get_g_spec_rules() -> List[Tuple[str, List[str]]]:
    pack = load_rule_pack()
    return [
        (str(entry["key"]), [str(p) for p in entry["patterns"]])
        for entry in pack["gSheetSpecRules"]
    ]


def get_g_spec_bounds() -> Dict[str, Tuple[float, Optional[float]]]:
    pack = load_rule_pack()
    return {
        str(key): (float(bounds[0]), float(bounds[1]) if bounds[1] is not None else None)
        for key, bounds in pack["gSheetBounds"].items()
    }


def get_dim_bounds() -> Dict[str, Tuple[int, Optional[int]]]:
    pack = load_rule_pack()
    return {
        str(key): (int(bounds[0]), int(bounds[1]) if bounds[1] is not None else None)
        for key, bounds in pack["dimBounds"].items()
    }


def get_dim_component_meta() -> Dict[str, Tuple[str, str]]:
    pack = load_rule_pack()
    return {
        str(key): (str(meta[0]), str(meta[1]))
        for key, meta in pack["dimComponentMeta"].items()
    }


def get_desc_item_matchers() -> List[Tuple[str, str, str]]:
    pack = load_rule_pack()
    return [
        (str(item[0]), str(item[1]), str(item[2]))
        for item in pack["descItemMatchers"]
    ]


def get_view_signatures() -> Dict[str, Dict[str, Any]]:
    """Return normalized view signature rules keyed by canonical GadSubViewTag."""
    pack = load_rule_pack()
    return {
        str(tag): {
            "patterns": [str(p) for p in sig["patterns"]],
            "excludePatterns": [str(p) for p in sig.get("excludePatterns", [])],
            "categoryAffinity": str(sig["categoryAffinity"]),
            "weight": float(sig["weight"]),
            "minHits": int(sig.get("minHits", 1)),
        }
        for tag, sig in pack["viewSignatures"].items()
    }


def get_cover_page_exclusions() -> List[str]:
    """Return cover/index page exclusion matchers from the shared rule pack."""
    pack = load_rule_pack()
    return [str(p) for p in pack["coverPageExclusions"]]
