"""Decoder for the game's native team lineup code (``B~...``).

The wire format is an interop reverse-engineering result.  Lookup facts were
referenced from sitkinYip/Rocodesk and verified there against 593 real codes.
We implement an independent, read-only decoder here for local team import; no
network call is made at runtime.

This decoder yields game names and code points.  ``spark.official_code_to_team``
then resolves those against *this project's* official PETBASE/SKILL_CONF ids
and the existing TeamService validation.
"""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

from .config import ROOT

DATA_DIR = ROOT / "data" / "official_codec"
CODE_HINT = "B~"
_WS = re.compile(r"\s+")


@lru_cache(maxsize=1)
def tables() -> dict[str, Any]:
    def read(name: str) -> dict:
        return json.loads((DATA_DIR / f"{name}.json").read_text(encoding="utf-8"))
    return {
        "pets": read("pets"),
        "skills": read("skills"),
        "natures": read("natures"),
        "codec": read("codec"),
    }


def extract_official_code(text: Any) -> str:
    """Pull a native lineup code out of a pasted post/comment block.

    The clipboard text often has a ``### 队伍3`` heading, ``#`` comments and
    the game's “想要使用这套阵容…” footer around the actual ``B~...`` token.
    Whitespace inside a code (chat wrapping) is also ignored.
    """
    if not isinstance(text, str) or not text.strip():
        return ""
    compact = _WS.sub("", text)
    match = re.search(r"B~[A-Za-z0-9_~\-]+", compact)
    return match.group(0) if match else ""


def looks_like_official_code(text: Any) -> bool:
    return bool(extract_official_code(text))


def decode_lineup_code(text: str) -> dict[str, Any]:
    """Decode a native lineup code into named, structured members.

    Raises ``ValueError`` for malformed/unsupported codes with a terse Chinese
    reason suitable for display in the import dialog.
    """
    code = extract_official_code(text)
    if not code:
        raise ValueError("没有找到官方阵容码（需要以 B~ 开头的一整段码）")
    t = tables()
    pets_t, skills_t, natures_t, codec = t["pets"], t["skills"], t["natures"], t["codec"]
    pet_names: dict[str, str] = pets_t["by_code"]
    pet_ids = set(pet_names)
    skill_names: dict[str, str] = skills_t["by_code"]
    skill_ids = set(skill_names)
    magic_map: dict[str, str] = codec["magic"]
    blood_map: dict[str, str] = codec["bloodline"]
    nature_letters: dict[str, str] = natures_t["by_letter"]
    nature_data: list[dict] = natures_t["data"]
    default_nat: str = codec["defaults"]["natureLetter"]
    default_bl: str = codec["defaults"]["bloodlineLetter"]
    default_ev: str = codec["defaults"]["evCode"]
    dim_letters: dict[str, str] = codec["dimLetters"]
    evs_rev: dict[str, str] = codec["evsRev"]
    seg, empty, empty_seg = codec["seg"], codec["emptySkill"], codec["emptySkillSeg"]
    header = codec["header"]

    raw = _WS.sub("", code)
    if not raw or not raw.startswith("B~"):
        raise ValueError("官方阵容码不完整（应以 B~ 开头）")
    segments = raw.replace(empty, empty_seg + seg).split(seg)

    # Magic code sits after the six member blocks; find it from the right so
    # stray trailing/concatenated characters don't confuse the layout.
    magic_idx = -1
    for i in range(len(segments) - 1, -1, -1):
        value = segments[i]
        if value in magic_map or any(value.endswith(m) for m in magic_map):
            magic_idx = i
            break
    magic_code = ""
    magic_name = codec["defaults"]["magicName"]
    if magic_idx >= 0:
        value = segments[magic_idx]
        magic_code = value[-3:] if len(value) >= 3 and value[-3:] in magic_map else value
        magic_name = magic_map.get(magic_code, magic_name)

    start = 1 if segments[0] in ("", header) else 0
    limit = magic_idx if magic_idx >= 0 else len(segments)
    members: list[dict[str, Any]] = []
    for group in range(6):
        base = start + 9 * group
        if base + 5 >= limit:
            break
        w = segments[base]
        if group == 0 and w and re.match(r"^[A-Z]", w):
            w = w[1:]
        if not w:
            continue
        if w not in pet_ids and w != empty_seg:
            # Resync for unknown-but-extended tokens: accept only another
            # known code in this block.
            for k in range(base + 1, min(base + 7, limit)):
                cand = segments[k]
                if group == 0 and cand and re.match(r"^[A-Z]", cand):
                    cand = cand[1:]
                if cand in pet_ids:
                    base, w = k, segments[k]
                    break
        if w in magic_map or w == empty_seg:
            break
        if w not in pet_ids:
            raise ValueError(f"官方阵容码里有无法识别的精灵码：{w}")

        bl_letter = segments[base + 3] if base + 3 < len(segments) and segments[base + 3] else default_bl
        nat_letter = segments[base + 4] if base + 4 < len(segments) and segments[base + 4] else default_nat
        ev_seg = segments[base + 5] if base + 5 < len(segments) and segments[base + 5] else default_ev
        ev_code = ev_seg[:6] if len(ev_seg) >= 6 else default_ev
        slot_raw = [ev_seg[6:] if len(ev_seg) > 6 else ""]
        slot_raw += [segments[base + k] if base + k < len(segments) else "" for k in (6, 7, 8)]
        slots: list[str] = []
        codes: list[str] = []
        for raw_slot in slot_raw:
            if not raw_slot or raw_slot in (empty_seg, empty):
                slots.append("")
                continue
            if raw_slot in skill_ids:
                slots.append(raw_slot)
                codes.append(raw_slot)
                continue
            recovered = [part for part in raw_slot.split(empty) if part in skill_ids]
            if recovered:
                slots.append(recovered[-1])
                codes.append(recovered[-1])
            else:
                slots.append("")
        names = [skill_names[s] for s in slots if s]
        effective_nat = nat_letter if nat_letter in nature_letters else "A"
        nature = nature_letters.get(effective_nat, "")

        up_letter, down_letter = "A", "A"
        up_dim = down_dim = ""
        if magic_idx >= 0:
            if group == 0:
                first = segments[magic_idx + 1] if magic_idx + 1 < len(segments) else ""
                up_letter = first[1] if len(first) >= 2 else "A"
                down_letter = segments[magic_idx + 2] if magic_idx + 2 < len(segments) else "A"
            else:
                up_idx = magic_idx + 1 + 2 * group
                down_idx = magic_idx + 2 + 2 * group
                up_letter = segments[up_idx] if up_idx < len(segments) else "A"
                down_letter = segments[down_idx] if down_idx < len(segments) else "A"
            up_letter = up_letter or "A"
            down_letter = down_letter or "A"
            nature_row = next((e for e in nature_data if e.get("name") == nature), None)
            up_dim = (nature_row or {}).get("up", "")
            down_dim = (nature_row or {}).get("down", "")
            if up_letter != "A" and up_letter in dim_letters:
                up_dim = dim_letters[up_letter]
            if down_letter != "A" and down_letter in dim_letters:
                down_dim = dim_letters[down_letter]
            if up_dim and down_dim and up_dim != down_dim:
                row = next((e for e in nature_data if e.get("up") == up_dim and e.get("down") == down_dim), None)
                if row:
                    nature = row["name"]

        evs = [evs_rev.get(ev_code[i:i + 2], "") for i in (0, 2, 4)]
        members.append({
            "pet_code": w,
            "pet_name": pet_names.get(w, "未知宠物"),
            "types": list(pets_t.get("types_by_code", {}).get(w) or []),
            "ability": pets_t.get("ability_by_code", {}).get(w, ""),
            "bloodline_letter": bl_letter,
            "bloodline": blood_map.get(bl_letter, ""),
            "nature_letter": effective_nat,
            "nature": nature,
            "ev_code": ev_code,
            "evs": [x for x in evs if x],
            "skill_codes": codes,
            "skill_slots": slots,
            "skills": names,
            "tail_up": up_letter,
            "tail_down": down_letter,
        })
    if not members:
        raise ValueError("没有从官方阵容码中解析出任何精灵")
    return {
        "code": raw,
        "header": header,
        "magic_code": magic_code or "ZZH",
        "magic": magic_name,
        "count": len(members),
        "pets": members,
        "defaults_used": {
            "bloodline": default_bl,
            "nature": default_nat,
            "ev": default_ev,
        },
    }
