"""Spark Lab presentation layer.

This module does not contain battle math.  It only packages canonical engine
state, teams and events for the local web UI, and adds a builder-friendly pet
mapping plus optional per-step state snapshots ("frames") for the replay
theatre.  A frame is captured by the same engine instance that runs the battle,
never reconstructed from prose or approximate HP arithmetic.
"""

from __future__ import annotations

import base64
import binascii
import json
import os
import re
import sqlite3
import zlib
from functools import lru_cache
from pathlib import Path
from typing import Any

from . import dex, official_codec
from .config import DATA_DIR
from .db import scalar
from .engine.data import EngineData
from .services import BattleService, TeamService, ValidationError, _move_from_db

TAG_RE = re.compile(r"<[^>]+>")
CATEGORY_ZH = {"physical": "物攻", "magic": "魔攻", "status": "变化", "defense": "防御"}
PANEL_KEYS = ("hp", "attack", "defense", "special_attack", "special_defense", "speed")
APTITUDE_KEYS = ("hp", "atk", "def", "spatk", "spdef", "speed")
SHARE_PREFIX = "SPARK1:"
_SHARE_MAX_CHARS = 6000
_SHARE_MAX_JSON = 30000


def clean_text(value: Any) -> str:
    return TAG_RE.sub("", str(value or "")).strip()


def _frame_dir() -> Path:
    custom = os.environ.get("ROCO_ARENA_FRAME_DIR")
    return Path(custom).expanduser() if custom else DATA_DIR / "spark_frames"


def _frame_path(battle_id: str) -> Path:
    # battle ids are generated server-side (b-xxxxxxxxxx).  Reject path tokens
    # anyway because this helper also receives path parameters from the API.
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", battle_id):
        raise ValueError("invalid battle id")
    return _frame_dir() / f"{battle_id}.json"


def save_frames(battle_id: str, payload: dict) -> None:
    path = _frame_path(battle_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
                   encoding="utf-8")
    tmp.replace(path)


def load_frames(battle_id: str) -> list[dict]:
    try:
        path = _frame_path(battle_id)
    except ValueError:
        return []
    if not path.exists():
        return []
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    frames = doc.get("frames") if isinstance(doc, dict) else None
    return frames if isinstance(frames, list) else []


def _move_view(move) -> dict:
    return {
        "id": str(move.skill_id),
        "name": clean_text(move.name_zh),
        "element": move.element,
        "category": move.category,
        "category_zh": CATEGORY_ZH.get(move.category or "", move.category or ""),
        "power": move.base_power(),
        "cost": move.energy_cost,
        "priority": move.priority,
        "desc": clean_text(getattr(move, "desc", "")),
    }


def compact_snapshot(state, frame_index: int, event_from: int) -> dict:
    """Serialize exactly what the replay board needs from a BattleState."""
    field = state.field
    sides: dict[str, Any] = {}
    for side_id, side in state.sides.items():
        team = []
        for i, c in enumerate(side.team):
            team.append({
                "id": c.instance_id,
                "name": c.name,
                "pet_id": str(c.species_id),
                "hp": int(c.hp),
                "max_hp": int(c.max_hp),
                "energy": int(c.energy),
                "max_energy": int(c.max_energy),
                "fainted": bool(c.fainted or c.hp <= 0),
                "active": i == side.active_index,
                "statuses": {str(k): int(v) for k, v in (c.statuses or {}).items()},
                "stages": {str(k): round(float(v), 3) for k, v in (c.stages or {}).items()},
                "flat_stats": {str(k): float(v) for k, v in (c.flat_stats or {}).items()},
                "moves": [{
                    "id": str(ms.move.skill_id),
                    "name": clean_text(ms.move.name_zh),
                    "uses": int(ms.use_count),
                    "cost": int(ms.move.energy_cost),
                    "power": ms.move.base_power(),
                    "element": ms.move.element,
                    "category": ms.move.category,
                } for ms in c.move_slots],
            })
        sides[side_id] = {
            "name": side.name,
            "active": int(side.active_index),
            "available_hp": int(side.available_hp),
            "team": team,
        }
    return {
        "index": frame_index,
        "turn": int(state.turn),
        "finished": bool(state.finished),
        "winner": state.winner,
        "event_from": event_from,
        "event_to": len(state.events),
        "field": {
            "weather": field.weather,
            "weather_turns": int(field.weather_turns),
            "order_rule": field.order_rule,
            "environments": sorted(str(x) for x in (field.environments or set())),
        },
        "sides": sides,
    }


def overview(conn: sqlite3.Connection) -> dict:
    data = EngineData.load()
    meta = dex.meta()
    modes = dex.battle_modes()
    health_meta = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM meta")}
    player_features = {
        str(data.petbase[pid].get("pet_feature") or "")
        for pid in dex.player_pets()
        if str(data.petbase[pid].get("pet_feature") or "") in data.features
    }
    teams_count = scalar(conn, "SELECT count(*) FROM teams")
    battles_count = scalar(conn, "SELECT count(*) FROM battles")
    wins = {
        str(winner or "none"): int(n)
        for winner, n in conn.execute("SELECT winner, count(*) FROM battles GROUP BY winner")
    }
    return {
        "dataset": {
            "version": health_meta.get("game_data_version") or "unknown",
            "built_at": health_meta.get("built_at"),
            "schema_version": health_meta.get("schema_version"),
        },
        "counts": {
            "pets": meta["pets_player"],
            "pets_all": meta["pets_all"],
            "skills": meta["skills_player"],
            "skills_all": meta["skills_all"],
            "features": len(player_features),
            "modes": len(modes),
            "teams": teams_count,
            "battles": battles_count,
        },
        "wins": wins,
        "modes": modes,
        "elements": meta["elements"],
        "weathers": [
            {"id": str(k), "name": clean_text(v.get("name_zh") or k)}
            for k, v in data.weathers.items()
        ],
    }


@lru_cache(maxsize=1)
def pet_image_index() -> dict:
    """Public URL map for the bundled pet avatars; missing ids fall back in UI."""
    path = Path(__file__).resolve().parents[2] / "web" / "pet-images" / "manifest.json"
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"avatars": {}, "coverage": {"total": 0, "matched": 0}, "source_index": ""}
    avatars = {
        str(pid): f"/pet-images/{entry['file']}"
        for pid, entry in (doc.get("avatars") or {}).items()
        if isinstance(entry, dict) and entry.get("file")
    }
    return {
        "avatars": avatars,
        "coverage": doc.get("coverage") or {"total": len(avatars), "matched": len(avatars)},
        "source_index": doc.get("source_index") or "",
        "source_license": doc.get("source_license") or "",
    }


def _expanded_team(conn: sqlite3.Connection, team: dict, side_key: str,
                   data: EngineData | None = None) -> dict:
    """Resolve a stored team through the *same* combatant builder used on battle start."""
    data = data or EngineData.load()
    battle_svc = BattleService(conn, data)
    members = []
    for i, m in enumerate(team.get("members") or []):
        c = battle_svc._combatant_from_member(m, data, side_key=side_key, index=i)
        feat = data.features.get(str(c.ability_id or ""))
        blood = (data.blood_lines or {}).get(str(c.blood_id or "")) or {}
        members.append({
            "slot": i,
            "id": c.instance_id,
            "pet_id": str(c.species_id),
            "name": clean_text(c.name),
            "level": int(c.level),
            "nature": c.nature,
            "elements": [clean_text(e) for e in (c.elements or [])],
            "feature": {
                "id": str(c.ability_id or ""),
                "name": clean_text(feat.name_zh) if feat else "",
                "desc": clean_text(feat.desc) if feat else "",
            } if feat else None,
            "bloodline_id": c.blood_id,
            "bloodline_name": clean_text(blood.get("name") or ""),
            "max_hp": int(c.max_hp),
            "energy": int(c.energy),
            "max_energy": int(c.max_energy),
            "stats": {
                "hp": int(c.max_hp), "attack": int(c.base_stats.atk),
                "defense": int(c.base_stats.defense),
                "special_attack": int(c.base_stats.spatk),
                "special_defense": int(c.base_stats.spdef),
                "speed": int(c.base_stats.speed),
            },
            "moves": [_move_view(ms.move) for ms in c.move_slots],
        })
    try:
        rules = json.loads(team.get("rules_json") or "{}")
    except json.JSONDecodeError:
        rules = {}
    return {
        "team_id": team.get("team_id"),
        "name": team.get("name") or "未命名队伍",
        "size": len(members),
        "rules": rules,
        "mode_hint": rules.get("mode"),
        "created_at": team.get("created_at"),
        "side_key": side_key,
        "members": members,
    }


@lru_cache(maxsize=1)
def _official_to_nrc() -> dict[str, dict]:
    """Player-legal official PETBASE -> an NRC species row accepted by TeamService.create.

    The canonical service addresses teams by NRC species id while the dex is
    addressed by official PETBASE id.  The builder only exposes forms for which
    this mapping exists, so no out-of-pool or unmapped form can be submitted.
    """
    data = EngineData.load()
    player = dex.player_pets()
    pools = data.pet_skill_pools or {}
    out: dict[str, dict] = {}
    for nrc_id, row in sorted((data.species_petbase_map or {}).items()):
        pb = str(row.get("petbase_id") or "")
        if not pb or pb in out or pb not in player:
            continue
        pbrow = data.petbase.get(pb) or {}
        if int(pbrow.get("legal_petbase") or 0) != 1:
            continue
        if len([x for x in (pools.get(pb) or []) if str(x) in data.moves]) < 4:
            continue
        out[pb] = {"nrc_id": str(nrc_id), "name": clean_text(pbrow.get("name") or nrc_id)}
    return out


def builder_catalog(conn: sqlite3.Connection) -> dict:
    data = EngineData.load()
    mapping = _official_to_nrc()
    items = []
    for pb, row in mapping.items():
        detail = dex.get_pet(pb)
        if not detail or not detail.get("player"):
            continue
        items.append({
            "pet_id": pb,
            "species_id": row["nrc_id"],
            "name": detail["name"],
            "book_id": detail.get("book_id"),
            "elements": detail.get("elements") or [],
            "feature": detail.get("feature"),
            "panel": detail.get("panel") or {},
            "sum_race": detail.get("sum_race"),
            "chain_id": (detail.get("evolution") or {}).get("chain_id") or f"pet:{pb}",
            "chain_name": (detail.get("evolution") or {}).get("chain_name") or detail["name"],
        })
    items.sort(key=lambda x: (x.get("book_id") or 99999, x["name"], x["pet_id"]))
    return {"total": len(items), "items": items}


def create_builder_team(conn: sqlite3.Connection, payload: dict) -> dict:
    raw_members = payload.get("members") or []
    if not 1 <= len(raw_members) <= 6:
        raise ValidationError("队伍需要 1–6 只精灵")
    modes = {"3": "6001", "6": "1001"}
    mode = str(payload.get("mode") or modes.get(str(len(raw_members)), "1001"))
    mapping = _official_to_nrc()
    data = EngineData.load()
    members = []
    for i, m in enumerate(raw_members):
        pb = str(m.get("pet_id") or "")
        if pb not in mapping:
            raise ValidationError(
                f"第 {i + 1} 位精灵（{pb or '空'}）没有可用于手动配队的合法形态映射")
        moves = [str(x) for x in (m.get("moves") or [])]
        if len(moves) != 4:
            raise ValidationError(f"{mapping[pb]['name']}：请选择恰好 4 个技能")
        if len(set(moves)) != 4:
            raise ValidationError(f"{mapping[pb]['name']}：不能重复携带同一个技能")
        members.append({
            "species_id": mapping[pb]["nrc_id"],
            "name": mapping[pb]["name"],
            "level": 60,
            "growth_level": 0,
            "star": 5,
            "nature": (str(m.get("nature")) if m.get("nature") else None),
            "bloodline_id": 0,
            "ability_id": str((data.petbase.get(pb) or {}).get("pet_feature") or "") or None,
            "moves": moves,
            "source": "user",
            "evidence": "E3 spark-builder",
        })
    team = TeamService(conn).create({
        "name": str(payload.get("name") or "我的推演队").strip()[:40] or "我的推演队",
        "mode": mode,
        "members": members,
    })
    return _expanded_team(conn, team, "player", data)


def team_library(conn: sqlite3.Connection, limit: int = 100) -> list[dict]:
    """Enriched team library ordered newest-first."""
    data = EngineData.load()
    raw = TeamService(conn).list()
    out = []
    for team in raw[:max(1, min(limit, 200))]:
        try:
            full = TeamService(conn).get(team["team_id"])
            out.append(_expanded_team(conn, full, "player", data))
        except ValidationError:
            continue
    return out


def _member_dict(member: dict, key: str) -> dict:
    """Read the parsed dict fields even when older repositories left *_json only."""
    value = member.get(key)
    if isinstance(value, dict):
        return value
    raw = member.get(f"{key}_json")
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def team_share_code(conn: sqlite3.Connection, team_id: str) -> dict:
    """Encode a saved team as a compact, checksummed SPARK1 share code.

    This is a transport format, not encryption.  Import goes back through
    TeamService.create(), so the same pool/evolution/bloodline checks still run.
    """
    try:
        team = TeamService(conn).get(team_id)
    except ValidationError as exc:
        raise KeyError(team_id) from exc
    data = EngineData.load()
    mapping = _official_to_nrc()
    # Multiple NRC species rows can point at the same official PETBASE (e.g.
    # generated teams use sp-xxxx ids while the manual builder uses the
    # canonical NO.xxx row).  Transport only the official id; import maps it
    # back to the canonical player-legal NRC row accepted by TeamService.
    nrc_to_pb = {
        str(nrc_id): str((row or {}).get("petbase_id") or "")
        for nrc_id, row in (data.species_petbase_map or {}).items()
    }
    members = []
    for m in team.get("members") or []:
        species_id = str(m.get("species_id") or "")
        pb = nrc_to_pb.get(species_id) or (species_id if species_id in mapping else "")
        if not pb or pb not in mapping:
            raise ValidationError("这支队伍含有不支持分享的形态，请用图鉴中的可配队形态重新建队")
        item = {
            "pet": pb,
            "moves": [str(move_id) for move_id in (m.get("moves") or [])],
            "bloodline": int(m.get("bloodline_id") or 0),
            "level": int(m.get("level") or 60),
            "star": int(m.get("star") if m.get("star") is not None else 5),
            "growth": int(m.get("growth_level") or 0),
        }
        if m.get("nature"):
            item["nature"] = str(m["nature"])
        if str(m.get("ability_id") or ""):
            item["ability"] = str(m["ability_id"])
        for key in ("talent", "effort", "aptitude"):
            value = _member_dict(m, key)
            if value:
                item[key] = value
        if m.get("weight_kg") is not None:
            item["weight"] = m["weight_kg"]
        if m.get("height_m") is not None:
            item["height"] = m["height_m"]
        # Random-skill modes may put official random-pool moves outside the
        # pet's normal PetSkillIndex. TeamService.create trusts the "generated"
        # provenance marker for those moves, so preserve the *need* for it even
        # after an import normalized the stored member source to "user".
        pool = {str(x) for x in (data.pet_skill_pools or {}).get(pb) or []}
        needs_random_flag = False
        for move_id in item["moves"]:
            resolved = _move_from_db(conn, move_id, data, pool=sorted(pool) or None)
            if resolved is None or str(resolved.skill_id) not in pool:
                needs_random_flag = True
                break
        if str(m.get("source") or "") == "generated" or needs_random_flag:
            item["generated"] = True
        members.append(item)
    try:
        rules = json.loads(team.get("rules_json") or "{}")
    except json.JSONDecodeError:
        rules = {}
    doc = {"v": 1, "name": str(team.get("name") or "未命名队伍")[:40], "members": members}
    if rules.get("magic_skill"):
        doc["magic"] = str(rules["magic_skill"])
    raw = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    encoded = base64.urlsafe_b64encode(zlib.compress(raw, 9)).decode("ascii").rstrip("=")
    return {
        "team_id": team_id,
        "name": doc["name"],
        "size": len(members),
        "code": SHARE_PREFIX + encoded,
    }


def _share_int(value: Any, default: int, lo: int, hi: int, label: str) -> int:
    if value is None:
        value = default
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValidationError(f"分享码里的{label}无效")
    if int(value) != value or not lo <= int(value) <= hi:
        raise ValidationError(f"分享码里的{label}超出范围")
    return int(value)


def _share_stats(value: Any, allowed: tuple[str, ...], lo: int, hi: int, label: str) -> dict:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise ValidationError(f"分享码里的{label}格式无效")
    out: dict[str, int] = {}
    for key, raw in value.items():
        if key not in allowed:
            raise ValidationError(f"分享码里的{label}包含未知字段")
        out[key] = _share_int(raw, 0, lo, hi, f"{label}.{key}")
    return out


def _decode_share_doc(code: Any) -> dict:
    if not isinstance(code, str):
        raise ValidationError("请粘贴分享码")
    text = re.sub(r"\s+", "", code)
    if not text.startswith(SHARE_PREFIX):
        raise ValidationError(f"分享码需要以 {SHARE_PREFIX} 开头")
    body = text[len(SHARE_PREFIX):]
    if not body or len(body) > _SHARE_MAX_CHARS:
        raise ValidationError("分享码长度无效")
    try:
        raw = base64.b64decode(body + "=" * (-len(body) % 4), altchars=b"-_", validate=True)
        dec = zlib.decompressobj()
        out = dec.decompress(raw, _SHARE_MAX_JSON + 1)
        if len(out) > _SHARE_MAX_JSON or dec.unconsumed_tail:
            raise ValidationError("分享码内容过大")
        out += dec.flush()
        if not dec.eof:
            raise ValidationError("分享码内容不完整")
        doc = json.loads(out.decode("utf-8"))
    except ValidationError:
        raise
    except (ValueError, binascii.Error, zlib.error, UnicodeDecodeError, json.JSONDecodeError):
        raise ValidationError("分享码无效或已损坏，请确认复制完整") from None
    if not isinstance(doc, dict) or doc.get("v") != 1:
        raise ValidationError("分享码版本不被支持")
    return doc


def import_team_code(conn: sqlite3.Connection, code: Any) -> dict:
    """Validate, decode, and insert a shared team as a new library entry."""
    doc = _decode_share_doc(code)
    raw_members = doc.get("members")
    if not isinstance(raw_members, list) or not 1 <= len(raw_members) <= 6:
        raise ValidationError("分享码需要包含 1–6 只精灵")
    mapping = _official_to_nrc()
    data = EngineData.load()
    members = []
    for i, m in enumerate(raw_members):
        if not isinstance(m, dict):
            raise ValidationError(f"分享码第 {i + 1} 位成员格式无效")
        pb = str(m.get("pet") or "")
        row = mapping.get(pb)
        if not row:
            raise ValidationError(f"分享码第 {i + 1} 位精灵无法用于手动配队")
        moves = m.get("moves")
        if not isinstance(moves, list) or len(moves) != 4 or any(not isinstance(x, str) or not x for x in moves):
            raise ValidationError(f"{row['name']}：分享码需要恰好 4 个有效技能")
        if len(set(moves)) != 4:
            raise ValidationError(f"{row['name']}：分享码里的技能重复")
        nature = m.get("nature")
        if nature is not None and not isinstance(nature, str):
            raise ValidationError(f"{row['name']}：分享码里的性格无效")
        level = _share_int(m.get("level"), 60, 1, 100, "等级")
        star = _share_int(m.get("star"), 5, 0, 5, "星级")
        growth = _share_int(m.get("growth"), 0, 0, 50, "成长等级")
        bloodline = _share_int(m.get("bloodline"), 0, 0, 24, "血脉")
        talent = _share_stats(m.get("talent"), PANEL_KEYS, 0, 50, "天赋")
        effort = _share_stats(m.get("effort"), PANEL_KEYS, 0, 255, "努力值")
        aptitude = _share_stats(m.get("aptitude"), APTITUDE_KEYS, 0, 10, "资质")
        ability = str(m.get("ability") or (data.petbase.get(pb) or {}).get("pet_feature") or "")
        official_feature = str((data.petbase.get(pb) or {}).get("pet_feature") or "")
        if ability != official_feature:
            raise ValidationError(f"{row['name']}：分享码里的特性与官方特性不符")
        _member = {
            "species_id": row["nrc_id"],
            "name": row["name"],
            "level": level,
            "growth_level": growth,
            "star": star,
            "nature": nature.strip() if isinstance(nature, str) and nature.strip() else None,
            "bloodline_id": bloodline,
            "ability_id": official_feature or None,
            "aptitude": aptitude,
            "talent": talent,
            "effort": effort,
            "moves": moves,
            "source": "generated" if m.get("generated") is True else "shared",
            "evidence": "E3 spark-share",
        }
        for key, dest in (("weight", "weight_kg"), ("height", "height_m")):
            if m.get(key) is not None:
                value = m[key]
                if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
                    raise ValidationError(f"{row['name']}：分享码里的体型数据无效")
                _member[dest] = float(value)
        members.append(_member)
    name = doc.get("name")
    name = str(name).strip()[:40] if isinstance(name, str) else ""
    magic = doc.get("magic")
    if magic is not None and not isinstance(magic, str):
        raise ValidationError("分享码里的玩家魔法无效")
    team = TeamService(conn).create({
        "name": name or "分享队伍",
        "mode": "6001" if len(members) == 3 else "1001",
        "members": members,
        "magic_skill": magic,
    })
    return _expanded_team(conn, team, "player", data)


_EV_TO_APTITUDE = {
    "生命": "hp", "物攻": "atk", "魔攻": "spatk",
    "物防": "def", "魔防": "spdef", "速度": "speed",
}
_APTITUDE_KEYS = ("hp", "atk", "def", "spatk", "spdef", "speed")


def _official_move_candidates(data: EngineData, skill_name: str, skill_type: str,
                              pool: set[str]) -> list:
    candidates = [
        mv for mv in data.moves.values()
        if clean_text(mv.name_zh) == skill_name and str(mv.skill_id) in pool
    ]
    if skill_type:
        typed = [mv for mv in candidates if mv.element == skill_type]
        if typed:
            candidates = typed
    return sorted(candidates, key=lambda mv: str(mv.skill_id))


def import_official_lineup_code(conn: sqlite3.Connection, text: Any,
                                name: str | None = None) -> dict:
    """Import the game's native B~ lineup code through our existing legal team path.

    Native codes store game pet/skill codes, not our PETBASE/SKILL ids.  We
    resolve by name + type/ability + legal move pool, then re-run every
    TeamService.create check (bloodline, evolution chain, four moves, magic).
    """
    try:
        decoded = official_codec.decode_lineup_code(text)
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc
    data = EngineData.load()
    player_ids = dex.player_pets()
    pets_by_name: dict[str, list[str]] = {}
    for pid in sorted(player_ids, key=lambda p: (int(p) if p.isdigit() else 10**9, p)):
        row = data.petbase.get(pid) or {}
        pets_by_name.setdefault(clean_text(row.get("name") or pid), []).append(pid)
    skills_meta = official_codec.tables()["skills"].get("type_by_code", {})
    warnings: list[str] = []
    resolved_members: list[dict] = []
    for index, decoded_pet in enumerate(decoded["pets"]):
        pet_name = decoded_pet["pet_name"]
        candidates = pets_by_name.get(pet_name, [])
        if not candidates:
            raise ValidationError(f"官方阵容第 {index + 1} 位「{pet_name}」在当前本地图鉴里找不到")

        def _shape_ok(pid: str) -> bool:
            row = data.petbase.get(pid) or {}
            elements = list(data.pet_elements.get(pid) or [])
            if decoded_pet["types"] and set(elements) != set(decoded_pet["types"]):
                return False
            feat = data.features.get(str(row.get("pet_feature") or ""))
            if decoded_pet["ability"] and feat and clean_text(feat.name_zh) != decoded_pet["ability"]:
                return False
            return True

        shaped = [pid for pid in candidates if _shape_ok(pid)] or candidates
        scored: list[tuple[str, list]] = []
        failures: list[str] = []
        skill_names = list(decoded_pet["skills"])
        skill_codes = list(decoded_pet.get("skill_codes") or [])
        for pid in shaped:
            pool = {str(x) for x in (data.pet_skill_pools or {}).get(pid) or []}
            moves = []
            ok = True
            for j, skill_name in enumerate(skill_names):
                skill_type = (skills_meta.get(skill_codes[j]) if j < len(skill_codes) else "") or ""
                cands = _official_move_candidates(data, clean_text(skill_name), str(skill_type), pool)
                if not cands:
                    failures.append(f"{pet_name} 的合法技能池里没有「{skill_name}」")
                    ok = False
                    break
                if len(cands) > 1:
                    warnings.append(f"{pet_name} 的「{skill_name}」有同名变体，选了 {cands[0].skill_id}")
                moves.append(cands[0])
            if ok and len(moves) == 4:
                scored.append((pid, moves))
        # Some duplicate player forms have no NRC species row mapped to them;
        # prefer a form that TeamService.create can actually address.
        mapped_scored = [item for item in scored if item[0] in _official_to_nrc()]
        if mapped_scored:
            scored = mapped_scored
        if not scored:
            raise ValidationError(failures[0] if failures else f"「{pet_name}」无法映射到合法技能组合")
        pid, moves = scored[0]
        if len(scored) > 1:
            warnings.append(f"「{pet_name}」匹配到 {len(scored)} 个同形形态，选用 {pid}")
        row = data.petbase.get(pid) or {}
        blood_name = clean_text(decoded_pet.get("bloodline") or "")
        blood_id = 0
        for blood_key, blood_row in (data.blood_lines or {}).items():
            if blood_name and clean_text(blood_row.get("name") or "") == blood_name:
                blood_id = int(blood_row.get("id") or blood_key)
                break
        if blood_name and not blood_id:
            raise ValidationError(f"{pet_name}：官方血脉「{blood_name}」在当前数据中找不到")
        aptitude = {key: 0 for key in _APTITUDE_KEYS}
        for ev_name in decoded_pet.get("evs") or []:
            key = _EV_TO_APTITUDE.get(ev_name)
            if key:
                aptitude[key] = 10
        canonical = (_official_to_nrc().get(pid) or {}).get("nrc_id")
        if not canonical:
            raise ValidationError(f"{pet_name} 没有可用于建队的合法映射")
        resolved_members.append({
            "species_id": canonical,
            "name": clean_text(row.get("name") or pet_name),
            "level": 60,
            "growth_level": 0,
            "star": 5,
            "nature": decoded_pet.get("nature") or None,
            "bloodline_id": blood_id,
            "ability_id": str(row.get("pet_feature") or "") or None,
            "aptitude": aptitude,
            "moves": [str(mv.skill_id) for mv in moves],
            "source": "official_code",
            "evidence": "E3 official-lineup-code",
        })

    magic_skill = None
    if decoded.get("magic"):
        from .engine import player_magic as pm
        option = next(
            (row for row in pm.selectable_options(data)
             if clean_text(row.get("name_zh")) == decoded["magic"]),
            None,
        )
        if option is None:
            raise ValidationError(f"玩家魔法「{decoded['magic']}」在当前数据中找不到")
        magic_skill = str(option.get("skill_id"))
    team_name = str(name or f"官方阵容 · {decoded['pets'][0]['pet_name']}").strip()[:40]
    create_payload = {
        "name": team_name,
        "mode": "6001" if len(resolved_members) == 3 else "1001",
        "members": resolved_members,
        "magic_skill": magic_skill,
    }
    applied_magic = bool(magic_skill)
    try:
        team = TeamService(conn).create(create_payload)
    except ValidationError as exc:
        # A native lineup can name a magic that requires a target form not
        # represented in our NRC species map (e.g. 千棘盔 3332).  The members,
        # moves, natures and bloodlines are still perfectly importable; keep
        # the team and surface the one removed code field explicitly.
        message = str(exc)
        if magic_skill and ("没有合法目标" in message or "不被当前 PVP 配置允许" in message):
            warnings.append(f"官方魔法「{decoded['magic']}」在当前数据中没有合法目标，已导入阵容但清除魔法")
            apply_without_magic = dict(create_payload)
            apply_without_magic.pop("magic_skill", None)
            team = TeamService(conn).create(apply_without_magic)
            applied_magic = False
        else:
            raise
    view = _expanded_team(conn, team, "player", data)
    view["official_import"] = {
        "source": "official_lineup_code",
        "decoded_count": decoded["count"],
        "magic": decoded["magic"],
        "magic_applied": applied_magic,
        "evs": [p.get("evs") or [] for p in decoded["pets"]],
        "warnings": list(dict.fromkeys(warnings)),
    }
    return view


def import_any_team_code(conn: sqlite3.Connection, code: Any, name: str | None = None) -> dict:
    """Accept either our SPARK1 share code or the game's native B~ lineup code."""
    text = str(code or "")
    compact = re.sub(r"\s+", "", text)
    if "SPARK1:" in compact:
        return import_team_code(conn, text)
    if official_codec.looks_like_official_code(text):
        return import_official_lineup_code(conn, text, name=name)
    raise ValidationError("未识别到分享码：请粘贴 SPARK1:… 或官方 B~… 阵容码")


def battle_detail(conn: sqlite3.Connection, battle_id: str) -> dict:
    svc = BattleService(conn)
    try:
        battle = svc.get(battle_id)
    except ValidationError as exc:
        raise KeyError(battle_id) from exc
    data = EngineData.load()
    teams_svc = TeamService(conn)
    team_a = teams_svc.get(battle.get("team_a") or "")
    team_b = teams_svc.get(battle.get("team_b") or "")
    try:
        mode = svc._resolve_mode(str(battle.get("mode") or ""))
    except ValidationError:
        mode = {"pvp_mode_id": battle.get("mode"), "name_zh": battle.get("mode"),
                "team_num": len(team_a.get("members") or []), "available_hp": 4,
                "max_round": 50, "desc": ""}
    mode_summary = next(
        (m for m in dex.battle_modes() if str(m.get("pvp_mode_id")) == str(battle.get("mode"))),
        None,
    )
    if mode_summary:
        mode = mode_summary
    result = battle.get("result")
    if not isinstance(result, dict):
        try:
            result = json.loads(battle.get("result_json") or "{}")
        except json.JSONDecodeError:
            result = {}
    events = svc.events(battle_id)
    frames = load_frames(battle_id)
    return {
        "battle_id": battle_id,
        "status": battle.get("status"),
        "mode_id": str(battle.get("mode") or ""),
        "mode": mode,
        "seed": battle.get("seed"),
        "winner": battle.get("winner"),
        "turns": battle.get("turns"),
        "created_at": battle.get("created_at"),
        "finished_at": battle.get("finished_at"),
        "result": result,
        "teams": {
            "a": _expanded_team(conn, team_a, "player", data),
            "b": _expanded_team(conn, team_b, "opponent", data),
        },
        "events": events,
        "frames": frames,
    }


def battle_history(conn: sqlite3.Connection, limit: int = 30) -> list[dict]:
    svc = BattleService(conn)
    teams_svc = TeamService(conn)
    modes = {str(m["pvp_mode_id"]): m for m in dex.battle_modes()}
    out = []
    for b in svc.list(max(1, min(limit, 100))):
        try:
            result = json.loads(b.get("result_json") or "{}")
        except json.JSONDecodeError:
            result = {}
        mode = modes.get(str(b.get("mode")), {})
        try:
            ta = teams_svc.get(b.get("team_a") or "").get("name") or b.get("team_a")
        except ValidationError:
            ta = "已删除队伍"
        try:
            tb = teams_svc.get(b.get("team_b") or "").get("name") or b.get("team_b")
        except ValidationError:
            tb = "已删除队伍"
        bid = b.get("battle_id")
        out.append({
            "battle_id": bid,
            "mode_id": str(b.get("mode") or ""),
            "mode_name": mode.get("name_zh") or str(b.get("mode") or ""),
            "team_num": int(mode.get("team_num") or 0),
            "seed": b.get("seed"),
            "winner": b.get("winner"),
            "turns": b.get("turns"),
            "status": b.get("status"),
            "created_at": b.get("created_at"),
            "finished_at": b.get("finished_at"),
            "team_a": {"id": b.get("team_a"), "name": ta},
            "team_b": {"id": b.get("team_b"), "name": tb},
            "has_frames": bool(load_frames(str(bid or ""))),
            "state_hash": result.get("state_hash"),
            "events_count": result.get("events_count"),
        })
    return out
