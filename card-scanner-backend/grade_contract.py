"""Build the contract fields of a grading result (see CONTRACT.md).

Legacy fields stay on the result for older clients. Everything a new client
needs lives in `axes`, `overall`, `claims`, `reflections`, `cannotRuleOut`,
`capture`, `rectified` and `models`.
"""

from __future__ import annotations

import base64
from typing import Any

import cv2
import numpy as np

from defect_grouping import Detection, grade_weight
from service_config import CLASSICAL_VERSION

AXES = ("centering", "corners", "edges", "surface")

# The classical corner, edge and surface detectors have never been scored
# against graded cards, so their uncertainty is a declared band, not a
# measurement. It is labelled "heuristic-band" wherever it is reported.
HEURISTIC_BAND = {"corners": 1.0, "edges": 1.0, "surface": 1.5}

CERTIFICATION_NOTE = "This is an estimate from photos. It is not a grade from a grading company."
DISTRIBUTION_WITHHELD = (
    "No odds per grade are stated: there is no calibration on real graded cards to base them on. "
    "Use the low to high range."
)

# What two straight-on photos cannot establish, however good they are.
CANNOT_RULE_OUT: list[dict[str, str]] = [
    {
        "kind": "light_scratches",
        "reason": "Fine surface scratches only show when light rakes across the card. Straight-on photos can miss them.",
    },
    {
        "kind": "holo_scratches",
        "reason": "Scratches in foil appear and vanish with viewing angle. One angle per side is not enough to clear the foil.",
    },
    {
        "kind": "dents_and_impressions",
        "reason": "Shallow dents and pressure marks change the surface height, not its colour, so a flat photo does not show them.",
    },
    {
        "kind": "bends_and_warping",
        "reason": "A gentle bend or warp is flattened by the camera's view from above.",
    },
    {
        "kind": "print_lines",
        "reason": "Faint factory print lines need angled light to see.",
    },
    {
        "kind": "edge_thickness_wear",
        "reason": "Wear on the thickness of the edge is hidden when the card is photographed face on.",
    },
    {
        "kind": "alteration",
        "reason": "Trimming, recolouring, cleaning and pressing cannot be detected from these photos.",
    },
]


def _snap(value: float) -> float:
    return float(min(10.0, max(1.0, round(float(value) * 2.0) / 2.0)))


def _side_axis(axis: str, side_result: dict[str, Any] | None) -> dict[str, Any] | None:
    """One axis on one side: measured with an uncertainty, or withheld with a reason."""
    if side_result is None:
        return None
    cat = side_result[axis]
    if cat.withheld or cat.score is None:
        payload: dict[str, Any] = {
            "score": None,
            "status": "withheld",
            "reason": cat.withheld_reason or "Not measured.",
            "uncertainty": None,
        }
    else:
        # The contract promises half steps. A classical detector's 9.3 would
        # claim a precision that nothing here has measured.
        score = _snap(cat.score)
        if axis == "centering":
            low = cat.score_low if cat.score_low is not None else score
            high = cat.score_high if cat.score_high is not None else score
            uncertainty = {"low": float(min(low, score)), "high": float(max(high, score)), "basis": "border-fit"}
        else:
            band = HEURISTIC_BAND[axis]
            uncertainty = {"low": _snap(score - band), "high": _snap(score + band), "basis": "heuristic-band"}
        payload = {"score": score, "status": "measured", "reason": None, "uncertainty": uncertainty}
    if axis == "centering":
        measurement = (side_result.get("centeringInfo") or {}).get("measurement")
        if payload["status"] == "withheld" and isinstance(measurement, dict):
            # No ratio was measured, so none is shown: only what was seen of the layout.
            measurement = {"layout": measurement.get("layout")}
        payload["measurement"] = measurement
    return payload


def _axis(axis: str, combined: float | None, sides: dict[str, dict[str, Any] | None], reason: str | None) -> dict[str, Any]:
    per_side = {name: _side_axis(axis, result) for name, result in sides.items()}
    measured = [p for p in per_side.values() if p is not None and p["status"] == "measured"]
    sources: list[str] = []
    if measured:
        sources.append("classical")
        for result in sides.values():
            if result is not None and (result[axis].deviations or {}).get("source") == "classical+onnx":
                sources.append("onnx")
                break
    if combined is None or not measured:
        first_reason = next(
            (p["reason"] for p in per_side.values() if p is not None and p["status"] == "withheld"),
            reason or "Not measured.",
        )
        return {
            "score": None,
            "status": "withheld",
            "reason": reason or first_reason,
            "uncertainty": None,
            "sources": [],
            "sides": per_side,
        }
    low = min(float(p["uncertainty"]["low"]) for p in measured)
    high = max(float(p["uncertainty"]["high"]) for p in measured)
    basis = measured[0]["uncertainty"]["basis"]
    return {
        "score": float(combined),
        "status": "measured",
        "reason": None,
        "uncertainty": {"low": min(low, float(combined)), "high": max(high, float(combined)), "basis": basis},
        "sources": sources,
        "sides": per_side,
    }


def _crop_data_url(card: np.ndarray, box: dict[str, float], pad: float = 0.02) -> str | None:
    """Cut the claim's region from the untouched rectified card. No resampling, no smoothing."""
    h, w = card.shape[:2]
    x0 = int(max(0.0, box["x"] - pad) * w)
    y0 = int(max(0.0, box["y"] - pad) * h)
    x1 = int(min(1.0, box["x"] + box["width"] + pad) * w)
    y1 = int(min(1.0, box["y"] + box["height"] + pad) * h)
    if x1 - x0 < 4 or y1 - y0 < 4:
        return None
    ok, buf = cv2.imencode(".jpg", card[y0:y1, x0:x1], [int(cv2.IMWRITE_JPEG_QUALITY), 92])
    if not ok:
        return None
    return "data:image/jpeg;base64," + base64.b64encode(buf).decode("ascii")


def _full_data_url(card: np.ndarray) -> str | None:
    ok, buf = cv2.imencode(".jpg", card, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
    if not ok:
        return None
    return "data:image/jpeg;base64," + base64.b64encode(buf).decode("ascii")


def _claims(flaws: list[Detection], sides: dict[str, dict[str, Any] | None]) -> list[dict[str, Any]]:
    claims: list[dict[str, Any]] = []
    counters: dict[str, int] = {}
    for det in flaws:
        side = det.side or "front"
        result = sides.get(side)
        if result is None or det.severity in ("none",):
            continue
        key = f"{side}-{det.category}"
        counters[key] = counters.get(key, 0) + 1
        card = result.get("rawCardImage")
        localized = det.location is not None
        region = det.location if localized else None
        crop = _crop_data_url(card, region) if (localized and card is not None and region is not None) else None
        claims.append(
            {
                "id": f"{key}-{counters[key]}",
                "kind": det.kind,
                "category": det.category,
                "side": side,
                "severity": det.severity,
                "confidence": round(float(det.confidence), 3),
                "label": det.label,
                "region": region,
                "regionSpace": "rectified",
                "localized": localized,
                "crop": crop,
                "mergedFrom": int(det.merged_from),
                "affectsScore": grade_weight(det) > 0.0,
            }
        )
    return claims


def attach_contract(
    result: dict[str, Any],
    *,
    sides: dict[str, dict[str, Any] | None],
    captures: dict[str, Any],
    score_map: dict[str, float | None],
    overall: dict[str, Any],
    flaws: list[Detection],
) -> None:
    """Add the contract fields to `result` in place."""
    from model_inference import AXES as MODEL_AXES, axis_mode, model_version

    axes = {
        name: _axis(name, score_map.get(name), sides, (result.get(name) or {}).get("withheldReason"))
        for name in AXES
    }
    result["axes"] = axes

    used = [name for name in AXES if axes[name]["status"] == "measured" and name in (overall.get("axesUsed") or [])]
    withheld = [{"axis": name, "reason": axes[name]["reason"]} for name in AXES if axes[name]["status"] == "withheld"]
    estimate = overall.get("grade")
    sides_used = [name for name, r in sides.items() if r is not None]
    if estimate is None:
        result["overall"] = {
            "estimate": None,
            "status": "withheld",
            "reason": "Too little could be measured from these photos to state an overall estimate.",
            "low": None,
            "high": None,
            "axesUsed": [],
            "axesWithheld": withheld,
            "sidesUsed": sides_used,
            "method": "bottleneck",
            "certification": CERTIFICATION_NOTE,
        }
    else:
        result["overall"] = {
            "estimate": float(estimate),
            "status": "measured",
            "reason": None,
            "low": overall.get("low"),
            "high": overall.get("high"),
            "axesUsed": used,
            "axesWithheld": withheld,
            "sidesUsed": sides_used,
            "method": "bottleneck",
            "certification": CERTIFICATION_NOTE,
        }

    result["claims"] = _claims(flaws, sides)

    reflections: list[dict[str, Any]] = []
    for side, r in sides.items():
        if r is None:
            continue
        glare = r.get("glare") or {}
        for box in glare.get("boxes") or []:
            reflections.append(
                {
                    "side": side,
                    "region": box,
                    "regionSpace": "rectified",
                    "coverage": round(float(glare.get("coverage") or 0.0), 4),
                    "note": "Reflection, not a defect. Nothing under it was scored.",
                }
            )
    result["reflections"] = reflections

    cannot = [dict(item) for item in CANNOT_RULE_OUT]
    if sides.get("back") is None:
        cannot.insert(
            0,
            {
                "kind": "back_not_photographed",
                "reason": "No back photo was sent, so back centering, corners, edges and surface were not assessed.",
            },
        )
    for item in withheld:
        cannot.insert(0, {"kind": f"{item['axis']}_not_measured", "reason": str(item["reason"])})
    result["cannotRuleOut"] = cannot

    result["capture"] = {name: (cap.to_dict() if cap is not None else None) for name, cap in captures.items()}
    result["rectified"] = {
        name: (_full_data_url(r["rawCardImage"]) if r is not None and r.get("rawCardImage") is not None else None)
        for name, r in sides.items()
    }

    models: list[dict[str, Any]] = [
        {"id": "classical-cv", "kind": "classical", "mode": "active", "version": CLASSICAL_VERSION}
    ]
    from grading_service import surface_mode

    models.append(
        {
            "id": "classical-surface",
            "kind": "classical",
            "mode": surface_mode(),
            "version": CLASSICAL_VERSION,
            "output": {
                side: (r.get("shadowModels") or {}).get("surface-classical", {}).get("score") if r is not None else None
                for side, r in sides.items()
            },
        }
    )
    for axis in MODEL_AXES:
        mode = axis_mode(axis)
        entry: dict[str, Any] = {"id": f"onnx-{axis}", "kind": "onnx", "mode": mode, "version": model_version(axis)}
        if mode != "off":
            entry["output"] = {
                side: (r.get("shadowModels") or {}).get(axis, {}).get("score") if r is not None else None
                for side, r in sides.items()
            }
        models.append(entry)
    result["models"] = models
    result["estimatedGradedValue"] = None

    # A share per grade is a probability claim. It needs a calibration fitted on
    # real graded cards (models/calibration.json has none), so the estimate is
    # stated as a range and the distribution is withheld rather than shaped by hand.
    result["overall"]["distribution"] = {"status": "withheld", "reason": DISTRIBUTION_WITHHELD, "bins": []}
    result["psaDistribution"] = []
