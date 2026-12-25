#!/usr/bin/env python3
"""Tune the TeamPolicyAgent linear weights on random 5001 6v6 teams.

Usage:
    .venv/bin/python scripts/train_team_policy.py --iters 20

The script copies ``data/roco.db`` to a temporary directory, generates fixed
train / validation team pairs, and does a small seeded hill-climb around
``DEFAULT_WEIGHTS``. It writes ``configs/team_policy.json`` with the better
weights and the measured train/validation win rates.

Each candidate is scored on the *same* fixed team pairs, with both seats used
(model on side A, then model on side B) so seat/team-strength is not a
confound. Opponent is always the existing RuleAgent.
"""

from __future__ import annotations

import argparse
import copy
import json
import math
import os
import random
import shutil
import tempfile
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONFIG_PATH = ROOT / "configs" / "team_policy.json"


def _copy_db(source: Path, dest: Path) -> Path:
    if not source.is_file():
        raise SystemExit(
            f"找不到数据库 {source}；请先运行 .venv/bin/python -m roco_arena setup"
        )
    shutil.copy2(source, dest)
    return dest


def _make_pairs(conn, *, prefix: str, start: int, n_pairs: int) -> list[tuple[str, str]]:
    from roco_arena.services import TeamService

    svc = TeamService(conn)
    ids: list[str] = []
    for i in range(n_pairs * 2):
        team = svc.generate(seed=start + i, size=6, mode="5001",
                            name=f"{prefix}-{i:02d}")
        ids.append(team["team_id"])
    return [(ids[2 * i], ids[2 * i + 1]) for i in range(n_pairs)]


def _write_weights(path: Path, weights: dict[str, float]) -> None:
    path.write_text(json.dumps({"weights": weights}, ensure_ascii=False,
                               indent=2) + "\n", encoding="utf-8")


def _evaluate(battles, pairs: list[tuple[str, str]], *, seed_base: int,
              weights_file: Path) -> tuple[float, int, int]:
    """Return (model win rate, wins, games) on paired seat-swapped matches."""
    os.environ["ROCO_TEAM_POLICY_WEIGHTS"] = str(weights_file)
    wins = 0
    games = 0
    for i, (a, b) in enumerate(pairs):
        # Model on side A, then model on side B for the same two teams.
        for ta, tb, ap, ao, model_side in (
            (a, b, "model", "rule", "player"),
            (b, a, "rule", "model", "opponent"),
        ):
            res = battles.start({
                "team_a": ta, "team_b": tb, "seed": seed_base + i,
                "mode": "5001", "agent_player": ap, "agent_opponent": ao,
            })
            games += 1
            wins += int(res.get("winner") == model_side)
    return wins / max(1, games), wins, games


def main() -> int:
    ap = argparse.ArgumentParser(description="Tune TeamPolicyAgent on fixed 5001 team pairs")
    ap.add_argument("--iters", type=int, default=20)
    ap.add_argument("--train-pairs", type=int, default=40)
    ap.add_argument("--val-pairs", type=int, default=20)
    ap.add_argument("--seed", type=int, default=20261225)
    ap.add_argument("--db", type=Path, default=ROOT / "data" / "roco.db")
    ap.add_argument("--out", type=Path, default=CONFIG_PATH)
    ap.add_argument("--sigma", type=float, default=0.22,
                    help="multiplicative log-normal perturbation scale")
    args = ap.parse_args()

    from roco_arena.agents.team_policy_agent import DEFAULT_WEIGHTS
    from roco_arena.db import connect
    from roco_arena.services import BattleService

    rng = random.Random(args.seed)
    with tempfile.TemporaryDirectory(prefix="roco-policy-train-") as td:
        db = _copy_db(args.db, Path(td) / "roco.db")
        conn = connect(db)
        battles = BattleService(conn)
        train = _make_pairs(conn, prefix="policy-train", start=51000,
                            n_pairs=args.train_pairs)
        val = _make_pairs(conn, prefix="policy-val", start=61000,
                          n_pairs=args.val_pairs)
        cand_path = Path(td) / "candidate_weights.json"

        best = dict(DEFAULT_WEIGHTS)
        _write_weights(cand_path, best)
        train_rate, _, _ = _evaluate(battles, train, seed_base=510000,
                                     weights_file=cand_path)
        val_rate, _, _ = _evaluate(battles, val, seed_base=610000,
                                   weights_file=cand_path)
        print(f"start train={train_rate:.1%} val={val_rate:.1%}")
        default_train = train_rate
        default_val = val_rate
        best_train = train_rate
        best_val = val_rate
        accepted = 0

        # Hill-climb: perturb a random subset of weights; accept only if the
        # fixed training set improves. Validation is held out for final choice.
        for it in range(1, args.iters + 1):
            cand = dict(best)
            keys = rng.sample(list(cand), max(2, min(len(cand), 7)))
            for k in keys:
                factor = math.exp(rng.gauss(0.0, args.sigma))
                cand[k] = max(-8.0, min(8.0, cand[k] * factor))
                if abs(cand[k]) < 0.05:
                    cand[k] = 0.05 * (1 if rng.random() < 0.5 else -1)
            _write_weights(cand_path, cand)
            rate, wins, games = _evaluate(battles, train, seed_base=510000,
                                           weights_file=cand_path)
            ok = rate > best_train + 1e-9
            if ok:
                accepted += 1
                best, best_train = cand, rate
                val_rate, val_wins, val_games = _evaluate(
                    battles, val, seed_base=610000, weights_file=cand_path)
                best_val = val_rate
            print(f"iter {it:02d}/{args.iters} train={rate:.1%} "
                  f"({wins}/{games}) {'ACCEPT' if ok else ''}"
                  f"{' val=' + f'{val_rate:.1%}' if ok else ''}")

        # Only ship tuned weights if they also beat the prior on validation.
        # Otherwise keep the default (avoid a noisy train-set-only win).
        tuned_ok = best_val > default_val
        chosen = best if tuned_ok else dict(DEFAULT_WEIGHTS)
        chosen_train = best_train if tuned_ok else default_train
        chosen_val = best_val if tuned_ok else default_val
        meta = {
            "schema_version": 1,
            "name": "spark-team-policy-v1",
            "description": "队伍条件线性动作打分模型（输出招/换人/聚能）",
            "weights": chosen,
            "training": {
                "mode": "5001",
                "train_pairs": args.train_pairs,
                "validation_pairs": args.val_pairs,
                "iterations": args.iters,
                "accepted": accepted,
                "train_win_rate": round(chosen_train, 4),
                "validation_win_rate": round(chosen_val, 4),
                "selected": "tuned" if tuned_ok else "default_weights",
                "opponent": "rule",
            },
        }
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n",
                            encoding="utf-8")
        print(f"selected={'tuned' if tuned_ok else 'default'} "
              f"train={chosen_train:.1%} validation={chosen_val:.1%} "
              f"accepted={accepted} -> {args.out}")
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
