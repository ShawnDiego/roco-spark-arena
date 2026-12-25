"""HTTP endpoints consumed by the Spark Lab web client."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from . import spark
from .db import connect

router = APIRouter(prefix="/api/spark", tags=["spark"])


@router.get("/overview")
def overview():
    conn = connect()
    try:
        return spark.overview(conn)
    finally:
        conn.close()


@router.get("/images")
def images():
    return spark.pet_image_index()


@router.get("/teams")
def teams(limit: int = Query(100, ge=1, le=200)):
    conn = connect()
    try:
        return {"teams": spark.team_library(conn, limit)}
    finally:
        conn.close()


@router.get("/teams/{team_id}/share-code")
def team_share_code(team_id: str):
    conn = connect()
    try:
        try:
            return spark.team_share_code(conn, team_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="未找到要分享的队伍") from exc
    finally:
        conn.close()


@router.post("/teams/import-code", status_code=201)
def team_import_code(payload: dict):
    conn = connect()
    try:
        return spark.import_any_team_code(
            conn, payload.get("code"), name=payload.get("name") if isinstance(payload.get("name"), str) else None
        )
    finally:
        conn.close()


@router.get("/builder/catalog")
def builder_catalog():
    conn = connect()
    try:
        return spark.builder_catalog(conn)
    finally:
        conn.close()


@router.post("/builder/teams", status_code=201)
def builder_team_create(payload: dict):
    conn = connect()
    try:
        return spark.create_builder_team(conn, payload)
    finally:
        conn.close()


@router.get("/battles")
def battles(limit: int = Query(30, ge=1, le=100)):
    conn = connect()
    try:
        return {"battles": spark.battle_history(conn, limit)}
    finally:
        conn.close()


@router.get("/battles/{battle_id}")
def battle_detail(battle_id: str):
    conn = connect()
    try:
        try:
            return spark.battle_detail(conn, battle_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="未找到这场战报") from exc
    finally:
        conn.close()
