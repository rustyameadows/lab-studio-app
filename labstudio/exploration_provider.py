"""A single local inference call proposes a constrained batch; the host owns all execution."""

import json
from typing import Protocol

POLICY = "native-design-intent-v1"


class IntentProvider(Protocol):
    def propose(self, request: dict) -> dict:
        """Return one versioned native operation. The adapter has no engine or filesystem access."""


class LocalIntentProvider:
    """Deterministic stand-in for both simulated tiers. No transport or provider credentials."""

    def propose(self, request):
        intent = request["intent"]
        return {
            "version": 1,
            "operation": "design.prompt" if intent["mode"] == "prompt" else "variants.generate",
            "arguments": {
                "mode": intent["mode"],
                "count": intent["count"],
                "palette_ids": [spool["id"] for spool in request["spools"]],
                "target_indices": [part["index"] for part in request["selection"]],
            },
        }


def envelope(ctx, spec, model):
    from .exploration_recipes import labels

    doc = ctx["base"]
    names = labels(doc)
    return {
        "version": 1,
        "model": model,
        "policy": POLICY,
        "intent": {
            "mode": ctx["mode"],
            "count": spec.get("count", 1 if ctx["mode"] == "prompt" else 4),
            "prompt": ctx["prompt"],
        },
        "form": doc["form"],
        "dimensions": {"width": doc["width"], "height": doc["height"], "unit": "mm"},
        "selection": [{"index": index, "label": names[index]} for index in ctx["active"]],
        "spools": [{"id": key, "name": ctx["owned"][key]["name"]} for key in ctx["palette"]],
    }


def validate(result, request):
    if not isinstance(result, dict) or set(result) != {"version", "operation", "arguments"}:
        raise ValueError("The simulator returned an invalid native plan.")
    if type(result["version"]) is not int or result["version"] != 1:
        raise ValueError("Unsupported provider plan version.")
    mode = request["intent"]["mode"]
    operation = "design.prompt" if mode == "prompt" else "variants.generate"
    if result["operation"] != operation:
        raise ValueError("The provider requested an unsupported native operation.")
    args = result["arguments"]
    if not isinstance(args, dict) or set(args) != {"mode", "count", "palette_ids", "target_indices"}:
        raise ValueError("Unsupported native operation arguments.")
    if (
        args["mode"] != mode
        or type(args["count"]) is not int
        or not 1 <= args["count"] <= request["intent"]["count"]
    ):
        raise ValueError("The native plan exceeds the requested generation budget or scope.")
    for field, available in (
        ("palette_ids", {s["id"] for s in request["spools"]}),
        ("target_indices", {s["index"] for s in request["selection"]}),
    ):
        values = args[field]
        if (
            not isinstance(values, list)
            or len(values) > len(available)
            or any(type(n) is not int or n not in available for n in values)
            or len(values) != len(set(values))
        ):
            raise ValueError("The native plan references an unselected region or filament.")
    if len(json.dumps(result)) > 8192:
        raise ValueError("The native plan exceeds the response limit.")
    return result
