"""TeamPolicyAgent: 队伍条件动作模型（出招/换人/聚能）的回归测试。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from roco_arena.agents.base import AgentContext
from roco_arena.agents.bridge import observation_from_state, to_engine_action
from roco_arena.agents.team_policy_agent import (DEFAULT_WEIGHTS,
                                                  TeamPolicyAgent,
                                                  load_weights)
from roco_arena.engine import (BattleEngine, BattleState, EngineData,
                               FieldState, SideState)
from roco_arena.engine.state import Action
from tests.helpers import make_pet


@pytest.fixture(scope="module")
def data() -> EngineData:
    return EngineData.load()


def _attack(data, element: str) -> str:
    return next(m.skill_id for m in data.moves.values()
                if m.element == element and m.is_attack()
                and m.power_params and (m.power_params[0] or 0) > 0)


def _decision(data, agent, st, eng):
    legal = eng.legal_actions("player")
    obs = observation_from_state(st, "player", legal)
    return legal, agent.decide(
        obs, AgentContext(seed=4, tools={"engine": eng, "data": data}))


def test_model_switches_to_bench_type_counter(data):
    """草系当前被火克制，后备水的克制/承伤收益更高 → 模型应自动换水。"""
    grass = make_pet(data, "3001", "p-grass", [_attack(data, "草")],
                     elements=["草"])
    water = make_pet(data, "3001", "p-water", [_attack(data, "水")],
                     elements=["水"])
    fire = make_pet(data, "3001", "e-fire", [_attack(data, "火")],
                    elements=["火"])
    st = BattleState(battle_id="team-policy", mode_id="1001")
    st.sides["player"] = SideState("player", "A", [grass, water], 0, 4)
    st.sides["opponent"] = SideState("opponent", "B", [fire], 0, 4)
    st.field = FieldState()
    eng = BattleEngine(st, data, seed=4)
    eng.battle_start()
    agent = TeamPolicyAgent("player", seed=4)
    legal, decision = _decision(data, agent, st, eng)
    assert decision.action.kind == "switch"
    assert decision.action.switch_slot == 1
    # Every legal action received a score (not just the chosen one).
    assert len(agent.last_scores) == len([a for a in legal if a.kind != "flee"])
    assert len(agent.last_scores[0]["top_features"]) <= 4

    # Stepping the chosen switch with the converter must remain legal.
    eng.step(to_engine_action(decision, legal), Action("gather"))
    assert st.sides["player"].active is water


def test_model_picks_lethal_move_when_available(data):
    p = data.moves[_attack(data, "火")]
    fire = make_pet(data, "3001", "p-fire", [p.skill_id], elements=["火"],
                    energy=10)
    weak = make_pet(data, "3001", "e-weak", [_attack(data, "草")],
                    elements=["草"], hp=1)
    st = BattleState(battle_id="team-policy-lethal", mode_id="1001")
    st.sides["player"] = SideState("player", "A", [fire], 0, 4)
    st.sides["opponent"] = SideState("opponent", "B", [weak], 0, 4)
    st.field = FieldState()
    eng = BattleEngine(st, data, seed=9)
    eng.battle_start()
    agent = TeamPolicyAgent("player", seed=9)
    legal, decision = _decision(data, agent, st, eng)
    assert decision.action.kind == "move"
    assert decision.action.move_slot == 0
    assert any(row["features"].get("lethal") for row in agent.last_scores
               if row["kind"] == "move")


def test_model_weights_schema_and_load_override(data, tmp_path):
    doc = json.loads((Path(__file__).resolve().parents[1] /
                      "configs" / "team_policy.json").read_text(encoding="utf-8"))
    assert set(doc["weights"]) == set(DEFAULT_WEIGHTS)
    assert doc["name"] == "spark-team-policy-v1"
    custom = tmp_path / "weights.json"
    custom.write_text(json.dumps({"weights": {"damage_frac": 7.0}}), encoding="utf-8")
    loaded = load_weights(custom)
    assert loaded["damage_frac"] == 7.0
    assert loaded["lethal"] == DEFAULT_WEIGHTS["lethal"]


def test_model_battle_via_api_has_no_agent_errors_and_is_reproducible(client):
    ta = client.post("/api/teams/generate", json={
        "seed": 901, "size": 6, "mode": "1001", "name": "模型测试A"}).json()
    tb = client.post("/api/teams/generate", json={
        "seed": 902, "size": 6, "mode": "1001", "name": "模型测试B"}).json()
    body = {
        "team_a": ta["team_id"], "team_b": tb["team_id"], "seed": 17,
        "mode": "1001", "agent_player": "model", "agent_opponent": "rule",
        "capture_frames": True,
    }
    r1 = client.post("/api/battles", json=body)
    assert r1.status_code == 201, r1.text
    j1 = r1.json()
    detail = client.get(f"/api/spark/battles/{j1['battle_id']}").json()
    assert detail["result"]["agents"] == {"player": "model", "opponent": "rule"}
    events = detail["events"]
    bad = [e for e in events if e["kind"] in ("agent_error", "invalid_action")]
    assert not bad, bad[:3]
    assert any(e["kind"] == "move_used" for e in events)

    # Same seed must reproduce the model turn choices exactly.
    j2 = client.post("/api/battles", json=body).json()
    assert j2["state_hash"] == j1["state_hash"]
    assert j2["winner"] == j1["winner"]
    assert j2["turns"] == j1["turns"]
