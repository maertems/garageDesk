"""Erreurs 5xx consignées (§ 107) — sans base : l'écriture en base est remplacée."""
import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

import app.auth as auth
import app.routers.clients as clients_router
import app.services.error_service as erreurs
from app.main import app

ENTETES = {"X-Session-Id": "session-de-test"}
GARAGE = {"id": 1, "login": "garage", "role": "garage"}


class _Liste(list):
    pass


@pytest.fixture
def ecrits(monkeypatch, tmp_path):
    from app.config import settings

    sortie = _Liste()
    sortie.dossier = tmp_path
    monkeypatch.setattr(auth, "get_user_by_session", lambda sid: GARAGE if sid else None)
    monkeypatch.setattr(settings, "logsDir", str(tmp_path))
    monkeypatch.setattr(erreurs, "_logger_pret", False)
    monkeypatch.setattr(erreurs._logger, "handlers", [])
    monkeypatch.setattr(erreurs, "_vues", {})
    monkeypatch.setattr(
        erreurs, "_ecrire_en_base", lambda payload, user_id, ip: sortie.append((payload, user_id, ip))
    )
    return sortie


def _casser(monkeypatch, exc):
    def boum(*a, **kw):
        raise exc
    monkeypatch.setattr(clients_router, "db_cursor", boum)


async def appeler(chemin):
    # raise_app_exceptions=False : comme un vrai serveur, on veut la réponse 500
    # et non l'exception relevée par Starlette après le gestionnaire.
    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        return await c.get(chemin, headers=ENTETES)


async def test_exception_consignee_et_rendue_en_json(ecrits, monkeypatch):
    _casser(monkeypatch, TypeError("not enough arguments for format string"))
    r = await appeler("/api/v1/clients?search=dup")
    assert r.status_code == 500
    assert r.json() == {"code": "internalError", "message": "Erreur interne du serveur."}

    assert len(ecrits) == 1
    payload, user_id, _ip = ecrits[0]
    assert user_id == 1
    assert payload["method"] == "GET"
    assert payload["path"] == "/api/v1/clients"
    assert payload["query"] == {"search": "dup"}
    assert payload["status"] == 500
    assert payload["errorType"] == "TypeError"
    assert payload["error"] == "not enough arguments for format string"
    assert payload["user"] == "garage"
    # La trace désigne la ligne fautive, et tient dans sa limite.
    assert "boum" in payload["trace"]
    assert len(payload["trace"]) <= 4000

    journal = (ecrits.dossier / "errors.log").read_text(encoding="utf-8")
    assert '"errorType": "TypeError"' in journal


async def test_meme_erreur_une_seule_fois_en_base_mais_toujours_au_fichier(ecrits, monkeypatch):
    _casser(monkeypatch, RuntimeError("panne"))
    for _ in range(3):
        assert (await appeler("/api/v1/clients")).status_code == 500
    assert len(ecrits) == 1
    lignes = (ecrits.dossier / "errors.log").read_text(encoding="utf-8").splitlines()
    assert len(lignes) == 3

    # Une autre erreur sur la même route entre, elle.
    _casser(monkeypatch, RuntimeError("autre panne"))
    await appeler("/api/v1/clients")
    assert len(ecrits) == 2


async def test_5xx_leve_expres_consigne(ecrits, monkeypatch):
    _casser(monkeypatch, HTTPException(500, detail={"code": "numbering", "message": "compteur absent"}))
    r = await appeler("/api/v1/clients")
    assert r.status_code == 500
    assert r.json()["code"] == "numbering"
    assert len(ecrits) == 1
    assert ecrits[0][0]["error"] == "numbering: compteur absent"
    assert ecrits[0][0]["trace"] is None


async def test_4xx_non_consigne(ecrits, monkeypatch):
    _casser(monkeypatch, HTTPException(404, detail={"code": "notFound", "message": "x"}))
    assert (await appeler("/api/v1/clients")).status_code == 404
    monkeypatch.setattr(auth, "get_user_by_session", lambda sid: None)
    assert (await appeler("/api/v1/clients")).status_code == 401
    assert ecrits == []
    assert not (ecrits.dossier / "errors.log").exists()


async def test_base_en_panne_la_reponse_reste_500(ecrits, monkeypatch):
    def base_morte(*a, **kw):
        raise ConnectionError("base injoignable")
    monkeypatch.setattr(erreurs, "_ecrire_en_base", base_morte)
    monkeypatch.setattr(auth, "get_user_by_session", base_morte)
    r = await appeler("/api/v1/clients")
    assert r.status_code == 500
    assert r.json()["code"] == "internalError"
