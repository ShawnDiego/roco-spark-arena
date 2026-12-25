"""TeamStrengthModel: 队伍特征、权重文件、推荐队伍可复现性测试。"""

from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from roco_arena.engine import EngineData
from roco_arena.team_model import (FEATURE_NAMES, load_model, predict,
                                    team_features)

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def data() -> EngineData:
    return EngineData.load()


def _generated_team(client, seed: int):
    r = client.post("/api/teams/generate", json={
        "seed": seed, "size": 6, "mode": "5001", "name": f"team-model-test-{seed}"})
    assert r.status_code == 201, r.text
    tid = r.json()["team_id"]
    teams = client.get("/api/spark/teams").json()["teams"]
    return next(t for t in teams if t["team_id"] == tid)


def test_team_features_cover_all_legal_team_inputs(client, data):
    team = _generated_team(client, 701)
    feat = team_features(team, data)
    assert list(feat) == FEATURE_NAMES
    assert all(math.isfinite(v) for v in feat.values())
    assert feat["avg_speed"] > 0
    assert 0 <= feat["offense_coverage"] <= 1
    assert 0 <= feat["type_diversity"] <= 2
    # Population stats are taken from this team's six members, not a global.
    speeds = [m["stats"]["speed"] for m in team["members"]]
    assert feat["avg_speed"] == pytest.approx(sum(speeds) / 6)
    assert feat["max_speed"] == max(speeds)


def test_team_strength_weight_file_matches_feature_schema():
    model = load_model()
    assert model["name"] == "spark-team-strength-v1"
    assert model["features"] == FEATURE_NAMES
    assert len(model["coef"]) == len(FEATURE_NAMES)
    assert len(model["mean"]) == len(FEATURE_NAMES)
    assert len(model["scale"]) == len(FEATURE_NAMES)
    assert model["training"]["valid_pearson"] > 0.2


def test_selected_top_team_seed_is_reproducible_and_predicts_high(client, data):
    report = json.loads((ROOT / "reports" / "team_strength_report.json")
                        .read_text(encoding="utf-8"))
    top = report["top"][0]
    assert top["seed"] == 740045
    team = _generated_team(client, top["seed"])
    assert [m["name"] for m in team["members"]] == \
        [m["name"] for m in top["members"]]
    assert [m["nature"] for m in team["members"]] == \
        [m["nature"] for m in top["members"]]
    score = predict(load_model(), team_features(team, data))
    assert score > 0.9, score
