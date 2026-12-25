"""End-to-end checks for the Spark Lab data and replay API."""

from __future__ import annotations

import os
from pathlib import Path

CORE_MEMBER_FIELDS = (
    "name", "level", "star", "growth_level", "nature", "bloodline_id",
    "ability_id", "weight_kg", "height_m",
)


def _generated_team(client, seed: int, size: int = 3, mode: str = "6001"):
    response = client.post("/api/teams/generate", json={
        "seed": seed, "size": size, "mode": mode, "name": f"spark-test-{seed}",
    })
    assert response.status_code == 201, response.text
    return response.json()


def test_spark_overview_is_accurate(client):
    response = client.get("/api/spark/overview")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["counts"]["pets"] == 629
    assert body["counts"]["skills"] == 609
    assert body["counts"]["features"] == 251
    assert body["counts"]["modes"] == 10
    assert len(body["modes"]) == 10
    assert any(mode["name_zh"] == "闪耀大赛" for mode in body["modes"])
    assert body["weathers"]


def test_spark_builder_catalog_and_create(client):
    catalog = client.get("/api/spark/builder/catalog")
    assert catalog.status_code == 200
    data = catalog.json()
    assert data["total"] == len(data["items"]) >= 300

    chosen = data["items"][0]
    detail = client.get(f"/api/dex/{chosen['pet_id']}").json()
    moves = [move["id"] for move in detail["moves"][:4]]
    assert len(moves) == 4

    response = client.post("/api/spark/builder/teams", json={
        "name": "手工测试队",
        "members": [{"pet_id": chosen["pet_id"], "moves": moves}],
    })
    assert response.status_code == 201, response.text
    team = response.json()
    assert team["name"] == "手工测试队"
    assert team["size"] == 1
    assert team["members"][0]["pet_id"] == chosen["pet_id"]
    assert len(team["members"][0]["moves"]) == 4
    assert team["members"][0]["max_hp"] > 0

    # A builder team with fewer than four moves is rejected, not silently accepted.
    bad = client.post("/api/spark/builder/teams", json={
        "name": "缺少技能", "members": [{"pet_id": chosen["pet_id"], "moves": moves[:3]}],
    })
    assert bad.status_code == 400
    assert "4" in bad.json()["detail"]

    library = client.get("/api/spark/teams").json()["teams"]
    assert any(item["team_id"] == team["team_id"] for item in library)


def test_spark_battle_snapshots_line_up_with_engine_events(client):
    ta = _generated_team(client, 1101)
    tb = _generated_team(client, 1102)
    payload = {
        "team_a": ta["team_id"], "team_b": tb["team_id"], "seed": 17,
        "mode": "6001", "agent_player": "rule", "agent_opponent": "rule",
        "capture_frames": True,
    }
    response = client.post("/api/battles", json=payload)
    assert response.status_code == 201, response.text
    result = response.json()
    assert result["frames_count"] >= 2

    detail_response = client.get(f"/api/spark/battles/{result['battle_id']}")
    assert detail_response.status_code == 200
    detail = detail_response.json()
    frames = detail["frames"]
    events = detail["events"]

    assert len(frames) == result["frames_count"]
    assert frames[0]["event_from"] == 0
    assert frames[-1]["event_to"] == len(events)
    for previous, current in zip(frames, frames[1:]):
        assert current["event_from"] == previous["event_to"]
        assert current["event_to"] >= current["event_from"]
    assert frames[-1]["finished"] is True
    assert frames[-1]["winner"] == result["winner"]

    # Every frame is a complete, internally consistent combatant snapshot.
    for frame in frames:
        for side_id in ("player", "opponent"):
            side = frame["sides"][side_id]
            assert len(side["team"]) == 3
            assert sum(1 for m in side["team"] if m["active"]) <= 1
            for member in side["team"]:
                assert 0 <= member["hp"] <= member["max_hp"]
                assert len(member["moves"]) == 4
                assert member["energy"] >= 0
    assert any(
        member["hp"] < member["max_hp"]
        for frame in frames for side in frame["sides"].values() for member in side["team"]
    )
    assert detail["teams"]["a"]["team_id"] == ta["team_id"]
    assert detail["teams"]["b"]["team_id"] == tb["team_id"]
    assert "agents" not in detail["frames"][0]
    assert detail["result"]["agents"] == {"player": "rule", "opponent": "rule"}


def test_spark_same_seed_is_reproducible_and_history_exposes_frames(client):
    ta = _generated_team(client, 2101)
    tb = _generated_team(client, 2102)
    base = {
        "team_a": ta["team_id"], "team_b": tb["team_id"], "seed": 23,
        "mode": "6001", "agent_player": "rule", "agent_opponent": "random",
        "capture_frames": True,
    }
    first = client.post("/api/battles", json=base).json()
    second = client.post("/api/battles", json=base).json()
    assert first["state_hash"] == second["state_hash"]
    assert first["winner"] == second["winner"]
    assert first["events_count"] == second["events_count"]

    history = client.get("/api/spark/battles").json()["battles"]
    newest = history[0]
    assert newest["battle_id"] == second["battle_id"]
    assert newest["has_frames"] is True
    assert newest["team_a"]["name"] == ta["name"]
    assert newest["team_b"]["name"] == tb["name"]

    # Detail lookup is 404 for an unknown id, unlike the legacy service exception.
    assert client.get("/api/spark/battles/b-doesnotexist").status_code == 404


def test_spark_team_detail_matches_snapshot_identity(client):
    ta = _generated_team(client, 3101)
    detail = client.get(f"/api/teams/{ta['team_id']}").json()
    raw_ids = {member["instance_id"] for member in detail["members"]}
    spark_team = next(t for t in client.get("/api/spark/teams").json()["teams"]
                      if t["team_id"] == ta["team_id"])
    assert {m["id"] for m in spark_team["members"]} == raw_ids


def test_identical_input_rewrite_does_not_invalidate_runtime_db(db_file):
    """Upstream audit steps rewrite JSON byte-identically; that must not erase user data."""
    from roco_arena.db import _db_is_ready

    root = Path(__file__).resolve().parents[1]
    target = root / "data" / "game" / "sources.json"
    original_bytes = target.read_bytes()
    original = target.stat()
    try:
        target.write_bytes(original_bytes)
        os.utime(target, ns=(original.st_atime_ns, original.st_mtime_ns + 1_000_000_000))
        assert target.stat().st_mtime_ns != original.st_mtime_ns
        assert _db_is_ready(db_file) is True
    finally:
        target.write_bytes(original_bytes)
        os.utime(target, ns=(original.st_atime_ns, original.st_mtime_ns))


def _member_projection(member: dict) -> dict:
    import json

    out = {key: member.get(key) for key in CORE_MEMBER_FIELDS}
    for key in ("moves_json", "talent_json", "effort_json", "aptitude_json"):
        out[key] = json.loads(member.get(key) or "[]") if key == "moves_json" else json.loads(member.get(key) or "{}")
    return out


def test_share_code_roundtrip_for_generated_team(client):
    ta = _generated_team(client, 4101)
    response = client.get(f"/api/spark/teams/{ta['team_id']}/share-code")
    assert response.status_code == 200, response.text
    shared = response.json()
    code = shared["code"]
    assert code.startswith("SPARK1:")
    assert shared["team_id"] == ta["team_id"] and shared["size"] == 3
    assert "\n" not in code and " " not in code

    # Chat clients often wrap long lines; whitespace is ignored on import.
    wrapped = "  " + code[:14] + "\n" + code[14:] + "\n"
    imported_response = client.post("/api/spark/teams/import-code", json={"code": wrapped})
    assert imported_response.status_code == 201, imported_response.text
    imported = imported_response.json()
    assert imported["team_id"] != ta["team_id"]
    assert imported["name"] == ta["name"]
    assert imported["size"] == 3

    original_raw = client.get(f"/api/teams/{ta['team_id']}").json()
    imported_raw = client.get(f"/api/teams/{imported['team_id']}").json()
    assert [_member_projection(m) for m in imported_raw["members"]] == [
        _member_projection(m) for m in original_raw["members"]
    ]
    library = client.get("/api/spark/teams").json()["teams"]
    original = next(t for t in library if t["team_id"] == ta["team_id"])
    assert [m["pet_id"] for m in imported["members"]] == [m["pet_id"] for m in original["members"]]
    assert [m["stats"] for m in imported["members"]] == [m["stats"] for m in original["members"]]
    assert [[mv["id"] for mv in m["moves"]] for m in imported["members"]] == [
        [mv["id"] for mv in m["moves"]] for m in original["members"]
    ]
    import json
    assert json.loads(imported_raw["rules_json"]).get("magic_skill") == json.loads(
        original_raw["rules_json"]
    ).get("magic_skill")

    # The imported copy is not a decorative snapshot: it can enter the same battle.
    battle = client.post("/api/battles", json={
        "team_a": ta["team_id"], "team_b": imported["team_id"], "seed": 41,
        "mode": "6001", "agent_player": "rule", "agent_opponent": "rule",
        "capture_frames": True,
    })
    assert battle.status_code == 201, battle.text
    assert client.get(f"/api/spark/battles/{battle.json()['battle_id']}").status_code == 200


def test_share_code_roundtrip_for_manual_team(client):
    catalog = client.get("/api/spark/builder/catalog").json()["items"]
    chosen = catalog[0]
    detail = client.get(f"/api/dex/{chosen['pet_id']}").json()
    moves = [m["id"] for m in detail["moves"][:4]]
    created = client.post("/api/spark/builder/teams", json={
        "name": "分享测试队", "members": [{"pet_id": chosen["pet_id"], "moves": moves}],
    })
    assert created.status_code == 201
    team = created.json()
    code = client.get(f"/api/spark/teams/{team['team_id']}/share-code").json()["code"]
    imported = client.post("/api/spark/teams/import-code", json={"code": code})
    assert imported.status_code == 201, imported.text
    got = imported.json()
    assert got["name"] == "分享测试队"
    assert got["size"] == 1
    assert got["members"][0]["pet_id"] == chosen["pet_id"]
    assert [m["id"] for m in got["members"][0]["moves"]] == moves


def test_share_code_roundtrip_for_random_skill_team(client):
    """Random-skill modes can hold off-pool official moves; share import must stay usable."""
    team = _generated_team(client, 6101, 3, "9001")
    code = client.get(f"/api/spark/teams/{team['team_id']}/share-code").json()["code"]
    imported = client.post("/api/spark/teams/import-code", json={"code": code})
    assert imported.status_code == 201, imported.text
    got = imported.json()
    library = client.get("/api/spark/teams").json()["teams"]
    original = next(t for t in library if t["team_id"] == team["team_id"])
    assert [m["pet_id"] for m in got["members"]] == [m["pet_id"] for m in original["members"]]
    assert [[mv["id"] for mv in m["moves"]] for m in got["members"]] == [
        [mv["id"] for mv in m["moves"]] for m in original["members"]
    ]
    # Sharing the imported copy once more must still work (no lost provenance flag).
    second_code = client.get(f"/api/spark/teams/{got['team_id']}/share-code").json()["code"]
    assert client.post("/api/spark/teams/import-code", json={"code": second_code}).status_code == 201


def test_share_code_rejects_broken_or_unknown_codes(client):
    team = _generated_team(client, 5101)
    code = client.get(f"/api/spark/teams/{team['team_id']}/share-code").json()["code"]
    for bad in ("", "hello", "SPARK1:not-valid", code[:-6], code.replace("SPARK1:", "OTHER1:")):
        response = client.post("/api/spark/teams/import-code", json={"code": bad})
        assert response.status_code == 400, (bad, response.status_code, response.text)
        assert response.json()["detail"]
    assert client.get("/api/spark/teams/t-doesnotexist/share-code").status_code == 404


OFFICIAL_LINEUP_TEXT = """### 队伍3
# 魔法：进化之力
#
# 千棘盔：首领血脉、{泡沫幻影、毒液渗透、剧毒、疫病吐息}
# 琉璃水母：水系血脉、{天洪、鸩毒、疫病吐息、泡沫幻影}
# 裘卡：毒系血脉、{毒囊、毒液渗透、毒孢子、防御}
# 嘟嘟锅：毒系血脉、{毒雾、毒液渗透、毒孢子、吓退}
# 厉毒修萝：武系血脉、{连续毒针、趁火打劫、撕咬、缠丝劲}
# 恶魔狼：首领血脉、{吞噬、撕咬、蝙蝠、先发制人}
#
B~G0E~~~T~Y~BRBTBUa5QU~bKTk~bKUM~bKVw~ww~~~E~a~BSBPBRa5Pi~bKVc~bKVw~a5QU~xU~~~K~X~BSBPBUbKTa~bKTk~bKT4~ayDs~0o~~~K~a~BPBTBUbKUC~bKTk~bKT4~ayJK~1c~~~M~Z~BQBPBUbKTQ~bZA0~bY9O~bPOG~vD~~~T~Y~BQBPBUayAu~bY9O~bY86~ayGq~ZZH~FA~C~A~A~A~A~A~A~A~A~A~D~
"""


def test_native_official_lineup_code_imports_and_can_battle(client):
    response = client.post("/api/spark/teams/import-code", json={"code": OFFICIAL_LINEUP_TEXT})
    assert response.status_code == 201, response.text
    team = response.json()
    assert team["name"].startswith("官方阵容 · 千棘盔")
    assert team["size"] == 6
    assert [m["name"] for m in team["members"]] == [
        "千棘盔", "琉璃水母", "裘卡", "嘟嘟锅", "厉毒修萝", "恶魔狼",
    ]
    assert [m["nature"] for m in team["members"]] == [
        "胆小", "沉默", "开朗", "沉默", "热情", "开朗",
    ]
    assert [m["bloodline_name"] for m in team["members"]] == [
        "首领血脉", "水系血脉", "毒系血脉", "毒系血脉", "武系血脉", "首领血脉",
    ]
    assert [[mv["name"] for mv in m["moves"]] for m in team["members"]] == [
        ["泡沫幻影", "毒液渗透", "剧毒", "疫病吐息"],
        ["天洪", "鸩毒", "疫病吐息", "泡沫幻影"],
        ["毒囊", "毒液渗透", "毒孢子", "防御"],
        ["毒雾", "毒液渗透", "毒孢子", "吓退"],
        ["连续毒针", "趁火打劫", "撕咬", "缠丝劲"],
        ["吞噬", "撕咬", "蝙蝠", "先发制人"],
    ]
    import json
    raw = client.get(f"/api/teams/{team['team_id']}").json()
    # Our local snapshot has no legal NRC-mappable target for 进化之力 on this
    # exact team (千棘盔 3332, the evolvable form, has no NRC mapping), so the
    # importer keeps the whole team and records the one removed magic field.
    assert "magic_skill" not in json.loads(raw["rules_json"])
    assert team["official_import"]["magic"] == "进化之力"
    assert team["official_import"]["magic_applied"] is False
    assert any("进化之力" in warning for warning in team["official_import"]["warnings"])
    assert team["official_import"]["evs"][0] == ["魔攻", "魔防", "速度"]

    opponent = _generated_team(client, 7201, size=6, mode="1001")
    battle = client.post("/api/battles", json={
        "team_a": team["team_id"], "team_b": opponent["team_id"], "seed": 7201,
        "mode": "1001", "agent_player": "rule", "agent_opponent": "rule",
        "capture_frames": True,
    })
    assert battle.status_code == 201, battle.text
    assert client.get(f"/api/spark/battles/{battle.json()['battle_id']}").status_code == 200

    # Re-importing the same raw code creates a fresh copy, just like SPARK1.
    again = client.post("/api/spark/teams/import-code", json={"code": OFFICIAL_LINEUP_TEXT})
    assert again.status_code == 201
    assert again.json()["team_id"] != team["team_id"]


def test_native_official_code_rejects_corruption(client):
    response = client.post("/api/spark/teams/import-code", json={
        "code": "B~G0E~~~T~Y~not-a-real-lineup",
    })
    assert response.status_code == 400
    assert response.json()["detail"]


def test_pet_avatar_assets_and_manifest_are_served(client):
    response = client.get("/api/spark/images")
    assert response.status_code == 200
    body = response.json()
    avatars = body["avatars"]
    assert 580 <= len(avatars) <= 629
    assert body["coverage"]["matched"] == len(avatars)
    assert body["coverage"]["total"] == 629
    sample_id, sample_url = next(iter(avatars.items()))
    assert sample_url == f"/pet-images/avatar/{sample_id}.png"
    image = client.get(sample_url)
    assert image.status_code == 200
    assert image.headers["content-type"].startswith("image/png")
    assert image.content.startswith(b"\x89PNG\r\n\x1a\n")


def test_forced_switch_faint_is_charged_once(client):
    """A fainted active pet waiting for a substitute must not faint/charge MP twice."""
    from collections import Counter

    imported = client.post("/api/spark/teams/import-code", json={"code": OFFICIAL_LINEUP_TEXT})
    assert imported.status_code == 201, imported.text
    team = imported.json()
    opponent = _generated_team(client, 7201, size=6, mode="1001")
    battle = client.post("/api/battles", json={
        "team_a": team["team_id"], "team_b": opponent["team_id"], "seed": 7201,
        "mode": "1001", "agent_player": "rule", "agent_opponent": "rule",
        "capture_frames": True,
    })
    assert battle.status_code == 201, battle.text
    detail = client.get(f"/api/spark/battles/{battle.json()['battle_id']}").json()
    events = detail["events"]
    faint_keys = [
        (e["turn"], (e.get("payload") or {}).get("side"), (e.get("payload") or {}).get("instance_id"))
        for e in events if e["kind"] == "faint"
    ]
    assert faint_keys, "this regression scenario should have at least one faint"
    assert max(Counter(faint_keys).values()) == 1, "same pet was charged as fainted twice in one turn"
    for side in ("player", "opponent"):
        faints = sum(1 for k in faint_keys if k[1] == side)
        losses = sum(
            int((e.get("payload") or {}).get("amount") or 0)
            for e in events if e["kind"] == "mp_lost" and (e.get("payload") or {}).get("side") == side
        )
        # This seed's generated/imported teams have no +extra-MP-loss ability; one faint = one MP.
        assert losses == faints, (side, faints, losses)
