"""Team-strength model features + predictor for 5001 / 1001 legal teams.

``team_features`` turns an expanded team (the same shape as /api/spark/teams)
into a numeric description: six stats, type coverage/weakness, move quality
and lineup diversity. ``scripts/train_team_model.py`` fits a ridge regression
from simulated 5001 win-rate to these features and stores the coefficients in
``configs/team_strength_model.json``.

The predictor is deliberately separate from TeamPolicyAgent: TeamPolicyAgent
decides *which action to take with a given team*, TeamStrengthModel scores
*which team to bring*.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
MODEL_PATH = ROOT / "configs" / "team_strength_model.json"

FEATURE_NAMES = [
    "avg_hp", "avg_attack", "avg_defense", "avg_spatk", "avg_spdef",
    "avg_speed", "max_speed", "min_speed", "fast_count", "bulky_count",
    "sum_race_mean", "type_diversity",
    "offense_coverage", "offense_mult_mean",
    "weak_type_fraction", "max_shared_weakness", "resist_type_fraction",
    "best_power_mean", "avg_power_mean", "stab_rate", "status_move_rate",
    "boss_blood_count",
]


def _mean(values: list[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def team_features(team: dict, data) -> dict[str, float]:
    """Extract the fixed feature set from an expanded team.

    Expected member fields: ``stats`` (60级面板), ``elements``, ``pet_id``,
    ``moves`` [{element,power,category,cost}], ``bloodline_id``.  This is the
    shape returned by ``spark._expanded_team`` / `/api/spark/teams`.
    """
    members = team.get("members") or []
    n = max(1, len(members))
    stat_keys = ("hp", "attack", "defense", "special_attack",
                 "special_defense", "speed")
    stats = [{k: float((m.get("stats") or {}).get(k) or 0) for k in stat_keys}
             for m in members]
    all_types = sorted((getattr(data.type_chart, "single", None) or {}).keys())

    powers: list[float] = []
    attack_powers: list[float] = []
    attack_total = 0
    stab = 0
    move_total = 0
    for m in members:
        my_types = set(m.get("elements") or [])
        best_power = 0.0
        for mv in m.get("moves") or []:
            power = float(mv.get("power") or 0)
            powers.append(power)
            move_total += 1
            if mv.get("category") in ("physical", "magic") and power > 0:
                attack_total += 1
                attack_powers.append(power)
                best_power = max(best_power, power)
            if mv.get("element") in my_types:
                stab += 1
    best_power_mean = _mean([
        max([float(mv.get("power") or 0) for mv in (m.get("moves") or [])] or [0])
        for m in members
    ])

    # Offense/defense against every defender type in the chart.
    off_covered = 0
    off_mult_sum = 0.0
    weak_fraction_sum = 0.0
    resist_fraction_sum = 0.0
    max_shared_weakness = 0.0
    for t in all_types:
        best_vs = 1.0
        for m in members:
            for mv in m.get("moves") or []:
                el = mv.get("element")
                if el:
                    best_vs = max(best_vs, float(
                        data.type_chart.multiplier(el, [t])))
        if best_vs > 1.0:
            off_covered += 1
        off_mult_sum += best_vs
        weak = sum(1 for m in members
                   if float(data.type_chart.multiplier(t, list(m.get("elements") or []))) > 1.0)
        resist = sum(1 for m in members
                     if float(data.type_chart.multiplier(t, list(m.get("elements") or []))) < 1.0)
        wf = weak / n
        weak_fraction_sum += wf
        resist_fraction_sum += resist / n
        max_shared_weakness = max(max_shared_weakness, wf)

    type_count = len({el for m in members for el in (m.get("elements") or [])})
    species_rows = []
    for m in members:
        row = (getattr(data, "petbase", {}) or {}).get(str(m.get("pet_id") or ""))
        if row:
            species_rows.append(row)
    sum_race = _mean([float(r.get("SUM_race") or 0) for r in species_rows])

    out = {
        "avg_hp": _mean([s["hp"] for s in stats]),
        "avg_attack": _mean([s["attack"] for s in stats]),
        "avg_defense": _mean([s["defense"] for s in stats]),
        "avg_spatk": _mean([s["special_attack"] for s in stats]),
        "avg_spdef": _mean([s["special_defense"] for s in stats]),
        "avg_speed": _mean([s["speed"] for s in stats]),
        "max_speed": max([s["speed"] for s in stats] or [0.0]),
        "min_speed": min([s["speed"] for s in stats] or [0.0]),
        "fast_count": sum(1 for s in stats if s["speed"] >= 130) / n,
        "bulky_count": sum(1 for s in stats if s["hp"] >= 250) / n,
        "sum_race_mean": sum_race,
        "type_diversity": float(type_count) / n,
        "offense_coverage": off_covered / max(1, len(all_types)),
        "offense_mult_mean": off_mult_sum / max(1, len(all_types)),
        "weak_type_fraction": weak_fraction_sum / max(1, len(all_types)),
        "max_shared_weakness": max_shared_weakness,
        "resist_type_fraction": resist_fraction_sum / max(1, len(all_types)),
        "best_power_mean": best_power_mean / 100.0,
        "avg_power_mean": _mean(powers) / 100.0,
        "stab_rate": (stab / move_total) if move_total else 0.0,
        "status_move_rate": 1.0 - (attack_total / move_total) if move_total else 0.0,
        "boss_blood_count": sum(1 for m in members
                               if int(m.get("bloodline_id") or 0) == 19) / n,
    }
    # Keep the row shape stable if future feature lists change.
    return {k: float(out.get(k, 0.0)) for k in FEATURE_NAMES}


def load_model(path: str | Path | None = None) -> dict[str, Any]:
    p = Path(path or MODEL_PATH)
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def predict(model: dict[str, Any], features: dict[str, float]) -> float:
    if not model:
        return 0.0
    mu = model.get("mean") or []
    sd = model.get("scale") or []
    coef = model.get("coef") or []
    total = float(model.get("intercept") or 0.0)
    for i, name in enumerate(model.get("features") or []):
        if i >= len(coef):
            break
        z = (float(features.get(name, 0.0)) - float(mu[i])) / float(sd[i] or 1.0)
        total += float(coef[i]) * z
    return total
