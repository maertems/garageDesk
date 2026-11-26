"""Erreurs serveur (5xx) : consignées là où un administrateur les lira.

Jusqu'ici une exception non rattrapée ne laissait de trace que dans la sortie du
conteneur, que personne ne lit : la création de client a renvoyé 500 pendant six
semaines sans que rien ne le signale. Chaque 5xx est désormais écrit :

  * dans `auditEvents` (`serverError`), lu par Administration → Journaux → Erreurs.
    La table survit aux déploiements et part avec les sauvegardes ;
  * dans `<LOGS_DIR>/errors.log`, en JSON lines. C'est la seule trace quand la
    panne est justement la base.

Rien ici ne doit lever : on est déjà dans le traitement d'une erreur, et un échec
de journalisation ne doit ni la masquer ni changer la réponse.

Le corps de la requête n'est PAS consigné : il porte des données de clients, et un
mot de passe sur `/auth/login`. Méthode, chemin, paramètres d'URL et trace
suffisent à retrouver la ligne fautive.
"""
import json
import logging
import os
import threading
import time
import traceback
from logging.handlers import RotatingFileHandler

from fastapi import Request

EVENT_TYPE = "serverError"

_MESSAGE_MAX = 500
_TRACE_MAX = 4000
# Une route en panne appelée en boucle (page qui se recharge, script extérieur)
# écrirait une ligne par appel : la même erreur n'entre en base qu'une fois par
# fenêtre. Le fichier, lui, les garde toutes.
_FENETRE_SECONDES = 60

_vues: dict[tuple, float] = {}
_verrou = threading.Lock()

_logger = logging.getLogger("garagedesk.errors")
_logger_pret = False


def _fichier() -> logging.Logger | None:
    global _logger_pret
    if _logger_pret:
        return _logger
    try:
        from app.config import settings

        os.makedirs(settings.logsDir, exist_ok=True)
        handler = RotatingFileHandler(
            os.path.join(settings.logsDir, "errors.log"),
            maxBytes=10 * 1024 * 1024,
            backupCount=5,
            encoding="utf-8",
        )
        handler.setFormatter(logging.Formatter("%(message)s"))
        _logger.setLevel(logging.INFO)
        _logger.propagate = False
        _logger.addHandler(handler)
        _logger_pret = True
        return _logger
    except Exception:
        return None


def _deja_vue(signature: tuple) -> bool:
    maintenant = time.monotonic()
    with _verrou:
        if len(_vues) > 500:
            for cle in [c for c, t in _vues.items() if maintenant - t > _FENETRE_SECONDES]:
                del _vues[cle]
        derniere = _vues.get(signature)
        if derniere is not None and maintenant - derniere < _FENETRE_SECONDES:
            return True
        _vues[signature] = maintenant
        return False


def _utilisateur(request: Request) -> dict | None:
    """L'utilisateur de la requête, si sa session se retrouve sans effort.

    Peut aller en base (cache manquant) — et échouer si la base est la panne.
    """
    try:
        from app.auth import get_user_by_session
        from app.config import settings

        sid = request.headers.get(settings.sessionHeaderName) or request.cookies.get(
            settings.sessionCookieName
        )
        return get_user_by_session(sid) if sid else None
    except Exception:
        return None


def _ecrire_en_base(payload: dict, user_id: int | None, ip: str | None) -> None:
    from app.database import db_cursor
    from app.services.audit_service import log_event

    with db_cursor(commit=True) as cur:
        log_event(
            cur,
            event_type=EVENT_TYPE,
            entity_type="api",
            user_id=user_id,
            payload=payload,
            ip_address=ip,
        )


def record_server_error(
    request: Request,
    *,
    status_code: int = 500,
    exc: BaseException | None = None,
    message: str | None = None,
) -> None:
    """Consigne une réponse 5xx. Bloquant (fichier + base) : à appeler hors de la
    boucle d'événements. Ne lève jamais."""
    try:
        from app.services.log_service import _now_iso, get_client_ip

        if exc is not None:
            type_erreur = type(exc).__name__
            texte = str(exc)
            trace = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
            # La fin de la trace porte la ligne fautive ; le début, les couches du
            # serveur, identiques à chaque fois.
            trace = trace[-_TRACE_MAX:]
        else:
            type_erreur = "HTTPException"
            texte = message or ""
            trace = None

        user = _utilisateur(request)
        ip = get_client_ip(request)
        payload = {
            "method": request.method,
            "path": request.url.path,
            "query": dict(request.query_params) or None,
            "status": status_code,
            "errorType": type_erreur,
            "error": texte[:_MESSAGE_MAX],
            "user": user["login"] if user else None,
            "trace": trace,
        }

        journal = _fichier()
        if journal is not None:
            journal.info(
                json.dumps({"ts": _now_iso(), "ip": ip, **payload}, default=str, ensure_ascii=False)
            )

        if _deja_vue((request.method, request.url.path, type_erreur, texte[:200])):
            return
        _ecrire_en_base(payload, user["id"] if user else None, ip)
    except Exception:
        # Base injoignable, disque plein… : la sortie du conteneur garde la trace
        # d'origine, uvicorn l'écrivant de toute façon.
        pass
