"""TeamPolicyAgent — 看完整己方队伍后给每个合法动作打分的队伍策略模型。

与 RuleAgent 的单招启发式不同，这里把「该上谁 / 出什么招 / 是否聚能」
放在同一组候选里比较：

* 自己全队：每只精灵的血量、能量、速度、属性与可用技能；
* 对手：只用当前可见的出战精灵（与 BattleObservation 的隐藏信息口径一致）；
* 候选动作：出招、换某只后备、聚能（玩家魔法的组合字段也保留在合法动作里）；
* 特征：伤害占对方 HP 比例、斩杀与先手、属性克制、能量成本、治疗/防御、
  换入后的输出/承伤差、换人惯性等。

``configs/team_policy.json`` 保存线性权重；``scripts/train_team_policy.py``
用随机队伍的自博弈 / 对 RuleAgent 的配对对局搜索权重。模型仍是完全离线、
可复现的：同一 seed、同一输入状态会给出同一动作（无隐藏随机）。
"""

from __future__ import annotations

import json
import os
import random
from pathlib import Path
from typing import Any

from ..engine.damage import DamageContext
from .base import AgentContext, AgentDecision, BattleObservation

ROOT = Path(__file__).resolve().parents[3]
WEIGHTS_PATH = ROOT / "configs" / "team_policy.json"

# 初始权重（手写先验）；训练脚本会把更好的一组写回 configs/team_policy.json。
# 值只是相对分差，不是概率。特征名与 TeamPolicyAgent._candidate_features 对齐。
DEFAULT_WEIGHTS: dict[str, float] = {
    "is_attack": 0.0,
    "is_status": -0.2,
    "is_gather": 0.0,
    "is_switch": -0.2,
    "is_other": -2.0,
    "damage_frac": 1.8,
    "lethal": 2.5,
    "lethal_safe": 0.8,
    "type_adv": 0.5,
    "type_resist": -0.5,
    "priority_attack": 0.3,
    "cost_frac": -0.15,
    "heal_need": 1.2,
    "defense_move": 0.15,
    "counter_guess": 0.2,
    "gather_need": 1.2,
    "gather_no_attack": 1.2,
    "gather_risk": -0.4,
    "gather_waste": -0.3,
    "switch_off_gain": 0.4,
    "switch_damage_gain": 0.8,
    "switch_threat_reduction": 1.2,
    "switch_hp_gain": 0.4,
    "switch_speed_adv": 0.2,
    "switch_ko_risk": -0.4,
    "switch_recent": -2.0,
}


def load_weights(weights_path: str | Path | None = None) -> dict[str, float]:
    """Load the model weights; env ``ROCO_TEAM_POLICY_WEIGHTS`` overrides the path.

    Missing / malformed files fall back to DEFAULT_WEIGHTS so the agent stays
    usable in clean checkouts and in tests.
    """
    chosen = (
        weights_path
        or os.environ.get("ROCO_TEAM_POLICY_WEIGHTS")
        or WEIGHTS_PATH
    )
    raw: Any = {}
    try:
        doc = json.loads(Path(chosen).read_text(encoding="utf-8"))
        raw = doc.get("weights", doc) if isinstance(doc, dict) else {}
    except (OSError, ValueError, TypeError):
        raw = {}
    out = dict(DEFAULT_WEIGHTS)
    if isinstance(raw, dict):
        for key, value in raw.items():
            try:
                out[str(key)] = float(value)
            except (TypeError, ValueError):
                continue
    return out


class TeamPolicyAgent:
    """Linear, team-conditioned action-ranking policy (pure Python, seeded)."""

    def __init__(self, side_id: str = "player", seed: int = 0,
                 weights_path: str | Path | None = None):
        self.side_id = side_id
        self.seed = int(seed)
        self.rng = random.Random(seed)
        # Dedicated RNG for damage estimates so scoring never changes the real battle RNG.
        self._eval_rng = random.Random((self.seed ^ 0x5EED) & 0xFFFFFFFF)
        self.w = load_weights(weights_path)
        self._last_switch_turn: int | None = None
        self.last_scores: list[dict[str, Any]] = []

    # ------------------------------------------------------------------ decide
    def decide(self, obs: BattleObservation, ctx: AgentContext) -> AgentDecision:
        engine = (ctx.tools or {}).get("engine")
        data = (ctx.tools or {}).get("data")
        if engine is None or data is None:
            legal = [a for a in obs.legal_actions if a.kind != "flee"] \
                or obs.legal_actions
            return AgentDecision(action=self._pick(legal), confidence=0.0,
                                 rationale="team_policy: no engine context")

        legal = [a for a in obs.legal_actions if a.kind != "flee"]
        if not legal:
            return AgentDecision(action=self._pick(obs.legal_actions),
                                 confidence=0.0,
                                 rationale="team_policy: no non-flee action")
        state = engine.state
        side_id = self.side_id
        enemy_id = state.opponent_of(side_id)
        base = self._context(engine, data, side_id, enemy_id)
        ranked: list[tuple[float, Any, str]] = []
        self.last_scores = []

        for index, action in enumerate(legal):
            feat = self._candidate_features(
                action, engine, data, base)
            score = sum(self.w.get(name, 0.0) * value
                        for name, value in feat.items())
            ranked.append((score, index, action, feat))
            top = sorted(feat.items(), key=lambda kv: abs(kv[1]), reverse=True)[:4]
            self.last_scores.append({
                "kind": action.kind,
                "move_slot": action.move_slot,
                "switch_slot": action.switch_slot,
                "score": round(score, 4),
                "top_features": [(k, round(v, 4)) for k, v in top if v],
                "features": {k: round(v, 4) for k, v in feat.items() if v},
            })

        # Stable max: ties resolve by legal-action order, not wall clock.
        score, _, action, _ = max(ranked, key=lambda row: (row[0], -row[1]))
        if action.kind == "switch":
            self._last_switch_turn = int(obs.turn)
        why = []
        for row in sorted(ranked, key=lambda r: r[0], reverse=True)[:3]:
            why.append(
                f"{row[2].kind}"
                f"{'#' + str(row[2].move_slot) if row[2].move_slot is not None else ''}"
                f"{'/' + str(row[2].switch_slot) if row[2].switch_slot is not None else ''}"
                f"={row[0]:.2f}"
            )
        confidence = min(1.0, max(0.0, 1.0 / (1.0 + 2.71828 ** (-max(-20.0, min(20.0, score))))))
        return AgentDecision(action=action, confidence=confidence,
                             rationale="team_policy: " + " · ".join(why))

    # ------------------------------------------------------------ context / helpers
    def _pick(self, legal: list[Any]) -> Any:
        return legal[self.rng.randrange(len(legal))] if legal else None

    def _context(self, engine, data, side_id: str, enemy_id: str) -> dict[str, Any]:
        state = engine.state
        mine = state.sides[side_id]
        foe = state.sides[enemy_id]
        cur = mine.active
        enemy = foe.active
        hp_self = cur.hp / max(1, cur.max_hp)
        hp_enemy = enemy.hp / max(1, enemy.max_hp)
        hp_team = sum(c.hp for c in mine.team) / max(1, sum(c.max_hp for c in mine.team))
        enemy_dmg = self._best_damage(engine, data, enemy, cur)
        threat_cur = enemy_dmg / max(1, cur.max_hp)
        cur_offense = self._best_type_mult(data, cur, enemy.elements)
        cur_dmg_frac = min(1.0, self._best_damage(engine, data, cur, enemy)
                           / max(1, enemy.hp))
        return {
            "state": state, "mine": mine, "foe": foe, "cur": cur,
            "enemy": enemy, "hp_self": hp_self, "hp_enemy": hp_enemy,
            "hp_team": hp_team,
            "threat_cur": threat_cur, "cur_offense": cur_offense,
            "cur_dmg_frac": cur_dmg_frac,
            "enemy_speed": enemy.effective_speed(),
            "cur_speed": cur.effective_speed(),
            "pred_cat": "attack" if enemy_dmg > 0 else None,
        }

    def _energy_cost(self, engine, cur, move) -> int:
        try:
            return int(engine._energy_cost(cur, move))
        except Exception:
            return int(getattr(move, "energy_cost", 0) or 0)

    def _affordable_attack(self, engine, attacker) -> list[tuple[Any, int]]:
        """(slot, estimated_damage) for affordable attacks, best damage first."""
        out = []
        for slot in attacker.active_moves():
            move = slot.move
            if not move.is_attack():
                continue
            cost = self._energy_cost(engine, attacker, move)
            if attacker.energy < cost or attacker.cooldowns.get(slot.slot_index, 0) > 0:
                continue
            out.append(slot)
        return out

    def _estimate(self, engine, data, attacker, defender, slot) -> int:
        move = slot.move
        if not move.is_attack():
            return 0
        try:
            ectx = DamageContext(
                attacker=attacker, defender=defender, move=move, slot=slot,
                field=engine.state.field, data=data, rng=self._eval_rng,
            )
            return max(0, int(engine.damage_model.compute(ectx).damage))
        except Exception:
            # A scoring feature must never crash the agent; 0 is the safe value.
            return 0

    def _best_damage(self, engine, data, attacker, defender) -> int:
        best = 0
        for slot in self._affordable_attack(engine, attacker):
            best = max(best, self._estimate(engine, data, attacker, defender, slot))
        return best

    def _best_type_mult(self, data, c, enemy_elements: list[str]) -> float:
        best = 1.0
        for slot in c.active_moves():
            if slot.move.is_attack():
                best = max(best, float(data.type_chart.multiplier(
                    slot.move.element, enemy_elements)))
        return best

    @staticmethod
    def _has_heal(move) -> bool:
        return any(
            (e or {}).get("kind") in ("heal_hp", "heal_energy")
            for e in (getattr(move, "plugin_effects", None) or [])
        )

    # --------------------------------------------------------------- features
    def _switch_context(self, engine, data, base, target) -> dict[str, float]:
        enemy = base["enemy"]
        old_off = base["cur_offense"]
        old_dmg = base["cur_dmg_frac"]
        old_threat = base["threat_cur"]
        new_off = self._best_type_mult(data, target, enemy.elements)
        new_dmg = min(1.0, self._best_damage(engine, data, target, enemy)
                      / max(1, enemy.hp))
        new_threat = self._best_damage(engine, data, enemy, target) \
            / max(1, target.max_hp)
        target_hp = target.hp / max(1, target.max_hp)
        recent = self._last_switch_turn is not None and (
            int(base["state"].turn) - self._last_switch_turn <= 2)
        return {
            "switch_off_gain": new_off - old_off,
            "switch_damage_gain": new_dmg - old_dmg,
            "switch_threat_reduction": old_threat - new_threat,
            "switch_hp_gain": target_hp - base["hp_self"],
            "switch_speed_adv": (1.0 if target.effective_speed() > base["enemy_speed"]
                                else 0.0),
            "switch_ko_risk": 1.0 if new_threat >= 1.0 else 0.0,
            "switch_recent": 1.0 if recent else 0.0,
        }

    def _candidate_features(self, action, engine, data, base) -> dict[str, float]:
        kind = action.kind
        f: dict[str, float] = {}
        if kind == "move":
            if action.move_slot is None or action.move_slot >= len(base["cur"].move_slots):
                f["is_other"] = 1.0
                return f
            slot = base["cur"].move_slots[action.move_slot]
            move = slot.move
            cost = self._energy_cost(engine, base["cur"], move)
            if move.is_attack():
                f["is_attack"] = 1.0
                est = self._estimate(engine, data, base["cur"], base["enemy"], slot)
                frac = min(1.0, est / max(1, base["enemy"].hp))
                f["damage_frac"] = frac
                f["type_adv"] = max(0.0, float(data.type_chart.multiplier(
                    move.element, base["enemy"].elements)) - 1.0)
                f["type_resist"] = max(0.0, 1.0 - float(data.type_chart.multiplier(
                    move.element, base["enemy"].elements)))
                lethal = est >= base["enemy"].hp
                f["lethal"] = 1.0 if lethal else 0.0
                goes_first = int(move.priority) > 0 or \
                    base["cur_speed"] >= base["enemy_speed"]
                f["lethal_safe"] = 1.0 if lethal and goes_first else 0.0
                f["priority_attack"] = 1.0 if int(move.priority) > 0 else 0.0
            else:
                f["is_status"] = 1.0
                f["defense_move"] = 1.0 if getattr(move, "skill_type", None) == 3 else 0.0
                if self._has_heal(move):
                    f["heal_need"] = max(0.0, 1.0 - base["hp_self"])
                counter_types = list(getattr(move, "counter_types", None) or [])
                f["counter_guess"] = 1.0 if base["pred_cat"] in counter_types else 0.0
            f["cost_frac"] = float(cost) / 10.0
            return f

        if kind == "gather":
            f["is_gather"] = 1.0
            f["gather_need"] = max(0.0, 1.0 - base["cur"].energy / 10.0)
            attacks = self._affordable_attack(engine, base["cur"])
            f["gather_no_attack"] = 1.0 if not attacks else 0.0
            f["gather_risk"] = min(1.5, base["threat_cur"])
            gain = int(getattr(engine, "gather_energy", 5) or 5)
            f["gather_waste"] = max(
                0.0, base["cur"].energy + gain - base["cur"].max_energy
            ) / max(1, base["cur"].max_energy)
            return f

        if kind == "switch":
            f["is_switch"] = 1.0
            idx = action.switch_slot
            if idx is None or idx >= len(base["mine"].team):
                f["is_other"] = 1.0
                return f
            target = base["mine"].team[idx]
            if not target.is_alive():
                f["is_other"] = 1.0
                return f
            f.update(self._switch_context(engine, data, base, target))
            return f

        f["is_other"] = 1.0
        return f
