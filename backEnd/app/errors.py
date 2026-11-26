from fastapi import Request
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from starlette.concurrency import run_in_threadpool

from app.services.error_service import record_server_error


def error_response(code: str, message: str, status_code: int = 400) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"code": code, "message": message},
    )


async def validation_exception_handler(request: Request, exc: RequestValidationError):
    errors = exc.errors()
    first = errors[0] if errors else {}
    msg = first.get("msg", "Validation error")
    loc = first.get("loc", [])
    if len(loc) > 1:
        msg = f"{loc[-1]}: {msg}"
    return error_response("validationError", msg, 422)


async def http_exception_handler(request: Request, exc):
    if hasattr(exc, "detail") and isinstance(exc.detail, dict):
        code = exc.detail.get("code", "error")
        message = exc.detail.get("message", str(exc.detail))
    elif hasattr(exc, "detail"):
        code = "error"
        message = str(exc.detail)
    else:
        code = "error"
        message = "An error occurred"
    status_code = exc.status_code if hasattr(exc, "status_code") else 500
    if status_code >= 500:
        # Un 5xx levé exprès par une route (numérotation de facture, réglages
        # d'entreprise absents) est une panne au même titre qu'une exception.
        await run_in_threadpool(
            record_server_error, request, status_code=status_code, message=f"{code}: {message}"
        )
    return JSONResponse(
        status_code=status_code,
        content={"code": code, "message": message},
    )


def unhandled_exception_handler(request: Request, exc: Exception):
    """Toute exception non rattrapée : consignée, puis rendue au format d'erreur
    de l'API au lieu du « Internal Server Error » en texte brut.

    Synchrone exprès : Starlette l'exécute alors dans son pool de threads, et la
    journalisation (fichier, base) ne gèle pas la boucle d'événements. Starlette
    relève ensuite l'exception : la trace reste dans la sortie du conteneur.
    """
    record_server_error(request, status_code=500, exc=exc)
    return error_response("internalError", "Erreur interne du serveur.", 500)
