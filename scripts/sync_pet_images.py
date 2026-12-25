#!/usr/bin/env python3
"""Download player-pet avatars from the community BWIKI mirror and build a manifest.

Source index: https://github.com/qaqdeyan/Rczs (site/pokedex.json)
Upstream data: https://github.com/JayeGT002/rocom-wiki-data
Images:         https://wiki.biligame.com/nrc (game artwork belongs to its rights holders)

This is a reproducibility helper, not a runtime dependency.  The site itself serves
the downloaded files from web/pet-images/ and never needs network access.

Usage:
    .venv/bin/python scripts/sync_pet_images.py
    .venv/bin/python scripts/sync_pet_images.py --force
"""
from __future__ import annotations

import argparse
import collections
import concurrent.futures
import json
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from roco_arena import dex  # noqa: E402
from roco_arena.engine.data import EngineData  # noqa: E402

INDEX_URL = "https://raw.githubusercontent.com/qaqdeyan/Rczs/main/site/pokedex.json"
AVATAR_DIR = ROOT / "web" / "pet-images" / "avatar"
MANIFEST = ROOT / "web" / "pet-images" / "manifest.json"
AVATAR_RE = re.compile(r"PetAvatar_(\d+)\.png")
UA = "roco-spark-arena/0.1 (local non-commercial research; pet avatar cache)"


def _get(url: str, timeout: int = 30) -> tuple[bytes, str]:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return response.read(), response.headers.get("Content-Type", "")


def _download(pid: str, url: str, force: bool) -> tuple[str, bytes | None, str]:
    dest = AVATAR_DIR / f"{pid}.png"
    if dest.exists() and dest.stat().st_size > 100 and not force:
        return pid, None, "kept"
    last = ""
    for attempt in range(3):
        try:
            data, ctype = _get(url, timeout=35)
            if not data.startswith(b"\x89PNG\r\n\x1a\n"):
                last = f"not a PNG (content-type={ctype or '?'})"
            else:
                dest.parent.mkdir(parents=True, exist_ok=True)
                tmp = dest.with_suffix(".png.part")
                tmp.write_bytes(data)
                tmp.replace(dest)
                return pid, data, "downloaded"
        except Exception as exc:  # pragma: no cover - network helper
            last = f"{type(exc).__name__}: {exc}"
            if attempt < 2:
                time.sleep(0.6 * (attempt + 1))
    return pid, None, last


def _build_candidates(index_doc: dict) -> dict[str, dict]:
    records = index_doc.get("records") or []
    by_avatar_id: dict[str, dict] = {}
    by_name: dict[str, list[dict]] = collections.defaultdict(list)
    for rec in records:
        url = str(rec.get("avatar_url") or "")
        m = AVATAR_RE.search(url)
        if m:
            by_avatar_id[m.group(1)] = rec
        if rec.get("name"):
            by_name[str(rec["name"])].append(rec)

    data = EngineData.load()
    player_ids = sorted(dex.player_pets())
    plans: dict[str, dict] = {}
    for pid in player_ids:
        row = data.petbase.get(pid) or {}
        name = str(row.get("name") or pid)
        rec = None
        match = ""
        if pid in by_avatar_id:
            rec, match = by_avatar_id[pid], "petbase_id"
        elif len(by_name.get(name, [])) == 1:
            rec, match = by_name[name][0], "exact_name"
        else:
            prefix = [r for r in records if str(r.get("name") or "").startswith(name + "（")
                      or str(r.get("name") or "").startswith(name + "(")]
            unique_urls = {str(r.get("avatar_url") or "") for r in prefix if r.get("avatar_url")}
            if len(unique_urls) == 1:
                rec, match = prefix[0], "name_prefix_shared_avatar"
            elif not rec:
                match = "direct_petbase_id"
        if rec:
            plans[pid] = {
                "name": name,
                "url": str(rec["avatar_url"]),
                "match": match,
                "source_name": rec.get("name"),
                "source_url": rec.get("source_url"),
            }
        else:
            plans[pid] = {
                "name": name,
                "url": f"https://wiki.biligame.com/nrc/Special:Redirect/file/PetAvatar_{pid}.png",
                "match": "direct_petbase_id",
                "source_name": name,
                "source_url": "https://wiki.biligame.com/nrc/精灵图鉴",
            }
    return plans


def main() -> int:
    ap = argparse.ArgumentParser(description="sync local player pet avatars from the community BWIKI mirror")
    ap.add_argument("--index-file", type=Path, help="use an already downloaded pokedex.json")
    ap.add_argument("--force", action="store_true", help="re-download files even if cached")
    ap.add_argument("--workers", type=int, default=8)
    args = ap.parse_args()

    if args.index_file and args.index_file.exists():
        index_doc = json.loads(args.index_file.read_text(encoding="utf-8"))
    else:
        raw, _ = _get(INDEX_URL, timeout=45)
        index_doc = json.loads(raw.decode("utf-8"))
        if not args.index_file:
            args.index_file = ROOT / ".cache" / "rczs_pokedex.json"
        args.index_file.parent.mkdir(parents=True, exist_ok=True)
        args.index_file.write_bytes(raw)

    plans = _build_candidates(index_doc)
    print(f"[images] {len(plans)} player pets; source index updated_at={index_doc.get('updated_at')}")

    results: dict[str, str] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futures = {pool.submit(_download, pid, plan["url"], args.force): pid
                   for pid, plan in plans.items()}
        for i, future in enumerate(concurrent.futures.as_completed(futures), 1):
            pid, data, status = future.result()
            results[pid] = status
            if i % 100 == 0 or i == len(futures):
                print(f"[images] {i}/{len(futures)} …", flush=True)

    manifest: dict = {
        "schema_version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source_index": INDEX_URL,
        "source_index_updated_at": index_doc.get("updated_at"),
        "source_license": index_doc.get("license"),
        "upstream": "https://github.com/JayeGT002/rocom-wiki-data",
        "note": "Pet artwork belongs to Tencent / Morefun and is not covered by the code MIT license.",
        "avatars": {},
    }
    missing: list[str] = []
    matches: collections.Counter = collections.Counter()
    for pid, plan in sorted(plans.items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else 10**9):
        dest = AVATAR_DIR / f"{pid}.png"
        if dest.is_file() and dest.stat().st_size > 100:
            manifest["avatars"][pid] = {
                "file": f"avatar/{pid}.png",
                "match": plan["match"],
                "source_name": plan["source_name"],
                "source_url": plan["source_url"],
            }
            matches[plan["match"]] += 1
        else:
            missing.append(pid)
    manifest["coverage"] = {"total": len(plans), "matched": len(manifest["avatars"]),
                             "missing": missing, "by_match": dict(matches)}
    manifest["total_bytes"] = sum((AVATAR_DIR / f"{pid}.png").stat().st_size
                                   for pid in manifest["avatars"] if (AVATAR_DIR / f"{pid}.png").exists())
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    kept = sum(1 for v in results.values() if v == "kept")
    down = sum(1 for v in results.values() if v == "downloaded")
    failed = [(pid, status) for pid, status in results.items() if status not in ("kept", "downloaded")]
    print(f"[images] matched={len(manifest['avatars'])} / {len(plans)} · added={down} · kept={kept} · missing={len(missing)}")
    if missing:
        print("[images] missing pet ids:", ", ".join(missing))
    for pid, why in failed[:10]:
        print(f"[images] skip {pid}: {why}")
    print(f"[images] manifest → {MANIFEST.relative_to(ROOT)} · {manifest['total_bytes']/1024:.0f} KiB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
