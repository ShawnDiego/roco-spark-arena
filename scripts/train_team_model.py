#!/usr/bin/env python3
"""Train and evaluate a team-strength model.

Run:  .venv/bin/python scripts/train_team_model.py

The script copies data/roco.db to a temp directory and generates:
  * training / validation team sets from fixed random seeds (5001 6v6)
  * a fixed opponent pool for the team-strength label
  * a candidate pool to select the final recommended team
  * a sealed 100-team test pool (only used after choosing the team)

Label = win rate over the opponent pool with both seat orientations, using
RuleAgent on both sides (so the label measures team quality, not our action
model's edge). Features are described in roco_arena.team_model. Coefficients
are fitted with ridge regression and saved to configs/team_strength_model.json.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import shutil
import tempfile
from collections import Counter
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MODEL_PATH = ROOT / "configs" / "team_strength_model.json"
REPORT_PATH = ROOT / "reports" / "team_strength_report.json"


def _eval_team(battles, team_id: str, opponents: list[str], *, seed_base: int,
               my_agent: str, enemy_agent: str) -> float:
    """Seat-swapped win rate of team_id against the opponent pool."""
    points = 0.0
    games = 0
    for j, opp in enumerate(opponents):
        seed = seed_base + j
        for team_a, team_b, ap, ao, side in (
            (team_id, opp, my_agent, enemy_agent, "player"),
            (opp, team_id, enemy_agent, my_agent, "opponent"),
        ):
            r = battles.start({
                "team_a": team_a, "team_b": team_b, "seed": seed,
                "mode": "5001", "agent_player": ap, "agent_opponent": ao,
            })
            w = r.get("winner")
            points += 1.0 if w == side else (0.5 if w is None else 0.0)
            games += 1
    return points / max(1, games)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--train-teams", type=int, default=80)
    ap.add_argument("--valid-teams", type=int, default=20)
    ap.add_argument("--label-opponents", type=int, default=8)
    ap.add_argument("--candidate-teams", type=int, default=500)
    ap.add_argument("--top-k", type=int, default=5)
    ap.add_argument("--test-opponents", type=int, default=100)
    ap.add_argument("--alpha", type=float, default=8.0)
    ap.add_argument("--seed", type=int, default=20261225)
    ap.add_argument("--db", type=Path, default=ROOT / "data" / "roco.db")
    ap.add_argument("--out", type=Path, default=MODEL_PATH)
    ap.add_argument("--report", type=Path, default=REPORT_PATH)
    ap.add_argument("--skip-test", action="store_true")
    args = ap.parse_args()

    from roco_arena import spark
    from roco_arena.db import connect
    from roco_arena.engine.data import EngineData
    from roco_arena.services import BattleService, TeamService
    from roco_arena.team_model import (FEATURE_NAMES, predict,
                                        team_features)

    os.environ["ROCO_ARENA_NO_AUTO_BUILD"] = "1"
    rng = random.Random(args.seed)
    data = EngineData.load()

    with tempfile.TemporaryDirectory(prefix="roco-team-model-") as td:
        db = Path(td) / "roco.db"
        shutil.copy2(args.db, db)
        conn = connect(db)
        ts = TeamService(conn)
        bs = BattleService(conn)

        def make(prefix: str, base: int, count: int) -> list[tuple[str, str]]:
            out = []
            for i in range(count):
                seed = base + i
                t = ts.generate(seed=seed, size=6, mode="5001",
                                name=f"{prefix}-{seed}")
                out.append((t["team_id"], seed))
            return out

        train = make("team-model-train", 710000, args.train_teams)
        valid = make("team-model-valid", 720000, args.valid_teams)
        label_opps = [tid for tid, _ in make("team-model-label-opp",
                                             730000, args.label_opponents)]
        candidates = make("team-model-candidate", 740000, args.candidate_teams)

        def feat(tid: str) -> dict[str, float]:
            raw = ts.get(tid)
            exp = spark._expanded_team(conn, raw, "player", data)
            return team_features(exp, data)

        def label(tid: str, idx: int) -> float:
            return _eval_team(bs, tid, label_opps,
                              seed_base=730000 + idx * 17,
                              my_agent="rule", enemy_agent="rule")

        print("evaluating labels on", len(train), "train and", len(valid), "valid teams…")
        Xtr, ytr = [], []
        for i, (tid, _) in enumerate(train):
            Xtr.append([feat(tid)[k] for k in FEATURE_NAMES])
            ytr.append(label(tid, i))
            if i % 20 == 19:
                print(f"  train label {i + 1}/{len(train)}")
        Xva, yva = [], []
        for i, (tid, _) in enumerate(valid):
            Xva.append([feat(tid)[k] for k in FEATURE_NAMES])
            yva.append(label(tid, i + 500))

        Xtr = np.asarray(Xtr, dtype=float)
        ytr = np.asarray(ytr, dtype=float)
        Xva = np.asarray(Xva, dtype=float)
        yva = np.asarray(yva, dtype=float)
        mu = Xtr.mean(axis=0)
        sd = Xtr.std(axis=0)
        sd[sd < 1e-9] = 1.0
        A = np.column_stack([np.ones(len(Xtr)), (Xtr - mu) / sd])
        reg = np.eye(A.shape[1]) * args.alpha
        reg[0, 0] = 0.0
        w = np.linalg.solve(A.T @ A + reg, A.T @ ytr)
        w0, coef = float(w[0]), [float(x) for x in w[1:]]

        def pred_vec(X):
            return ((X - mu) / sd) @ np.asarray(coef) + w0

        pv = pred_vec(Xva)
        if len(yva) > 1 and float(np.std(pv)) > 1e-12 and float(np.std(yva)) > 1e-12:
            corr = float(np.corrcoef(pv, yva)[0, 1])
        else:
            corr = 0.0
        print("train mean label", round(float(ytr.mean()) * 100, 1),
              "| valid mean label", round(float(yva.mean()) * 100, 1),
              "| holdout Pearson r", round(corr, 3))

        model = {
            "schema_version": 1,
            "name": "spark-team-strength-v1",
            "description": "队伍强度（5001 6v6）线性模型，用于从合法候选队伍中选最佳配队",
            "features": FEATURE_NAMES,
            "mean": [float(x) for x in mu],
            "scale": [float(x) for x in sd],
            "coef": coef,
            "intercept": w0,
            "training": {
                "train_teams": args.train_teams,
                "valid_teams": args.valid_teams,
                "label_opponents": args.label_opponents,
                "label_agent": "rule",
                "alpha": args.alpha,
                "train_mean_winrate": round(float(ytr.mean()), 4),
                "valid_mean_winrate": round(float(yva.mean()), 4),
                "valid_pearson": round(corr, 4),
            },
        }
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(model, ensure_ascii=False, indent=2) + "\n",
                            encoding="utf-8")

        # Score every candidate with the learned model; top-K are kept for
        # actual validation against a *new* sealed opponent pool.
        scored = []
        for tid, seed in candidates:
            f = feat(tid)
            scored.append((predict(model, f), tid, seed, f))
        scored.sort(key=lambda row: row[0], reverse=True)
        top = scored[:args.top_k]
        print("predicted top-k candidates:")
        for i, (score, tid, seed, _) in enumerate(top):
            print(f"  #{i+1} id={tid} seed={seed} predicted winrate={score:.3f}")

        report = {"model": str(args.out.relative_to(ROOT)) if args.out.is_relative_to(ROOT) else str(args.out), "features": FEATURE_NAMES,
                  "valid_pearson": corr, "top": []}
        if not args.skip_test:
            test_opps = [tid for tid, _ in
                         make("team-model-sealed-opp", 750000,
                              args.test_opponents)]
            for i, (score, tid, seed, _) in enumerate(top):
                wr = _eval_team(bs, tid, test_opps, seed_base=800000 + i * 1000,
                                my_agent="rule", enemy_agent="rule")
                exp = spark._expanded_team(conn, ts.get(tid), "player", data)
                report["top"].append({
                    "rank": i + 1, "team_id": tid, "seed": seed,
                    "predicted": round(score, 4),
                    "sealed_test_winrate_rule": round(wr, 4),
                    "members": [
                        {"name": m["name"], "nature": m["nature"],
                         "moves": [mv["name"] for mv in m["moves"]]}
                        for m in exp["members"]
                    ],
                })
                print(f"  sealed test #{i+1}: {wr:.1%} (seed {seed})")

        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n",
                               encoding="utf-8")
        print("wrote", args.out, "and", args.report)
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
