import json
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
)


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
