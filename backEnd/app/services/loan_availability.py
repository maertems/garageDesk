"""Disponibilité d'un véhicule de prêt sur une période.

Une réservation occupe son véhicule de `startDate` à `endDate`, ou **sans limite**
quand la date de fin manque : tant que le retour n'est pas renseigné, le véhicule
ne peut être prêté à personne d'autre pour une date postérieure à son départ.
Décision du garage (17 décembre 2026), à revoir à l'usage.

Jusqu'ici seul l'écran refusait un véhicule « déjà prêté », et sans regarder la
période demandée : un véhicule sorti aujourd'hui ne pouvait pas être réservé pour
une date où il serait rentré. L'API, elle, ne contrôlait rien.

Les comparaisons portent sur les valeurs telles qu'elles sont stockées (DATETIME
sans fuseau). Un prêt saisi depuis un rendez-vous n'a que des jours : il occupe
de 00:00 à 23:59:59 — un retour et un nouveau départ le même jour ne sont donc
possibles que si le premier prêt porte une heure de fin, ce que seule la fiche de
réservation permet de saisir.
"""
from datetime import datetime, timezone

from fastapi import HTTPException


def _naif(v: datetime | None) -> datetime | None:
    """Datetime avec fuseau → UTC sans fuseau, comme la base le stocke."""
    if v is not None and v.tzinfo is not None:
        return v.astimezone(timezone.utc).replace(tzinfo=None)
    return v


def chevauche(
    debut: datetime,
    fin: datetime | None,
    autre_debut: datetime,
    autre_fin: datetime | None,
) -> bool:
    """Deux périodes se chevauchent-elles ? Une fin absente vaut « sans limite ».

    Bornes strictes : un prêt qui commence à l'instant exact où un autre finit ne
    le chevauche pas.
    """
    if fin is not None and autre_debut >= fin:
        return False
    if autre_fin is not None and debut >= autre_fin:
        return False
    return True


def find_conflict(
    cur,
    loan_vehicle_id: int,
    start: datetime,
    end: datetime | None,
    *,
    exclude_reservation_id: int | None = None,
    exclude_appointment_id: int | None = None,
) -> dict | None:
    """La première réservation du véhicule qui chevauche la période, ou None.

    `exclude_*` écarte la réservation que l'on est en train de modifier, désignée
    par son identifiant ou par celui du rendez-vous qui la porte.
    """
    start, end = _naif(start), _naif(end)
    # Le filtre SQL ne fait qu'écarter les prêts terminés avant le début ; la
    # décision est prise en Python, par la même fonction que les tests.
    cur.execute(
        """
        SELECT id, appointmentId, startDate, endDate
        FROM loanReservations
        WHERE loanVehicleId = %s AND (endDate IS NULL OR endDate > %s)
        ORDER BY startDate
        """,
        (loan_vehicle_id, start),
    )
    for r in cur.fetchall():
        if exclude_reservation_id is not None and r["id"] == exclude_reservation_id:
            continue
        if exclude_appointment_id is not None and r.get("appointmentId") == exclude_appointment_id:
            continue
        if chevauche(start, end, r["startDate"], r["endDate"]):
            return r
    return None


def message_conflit(conflit: dict, start: datetime) -> str:
    debut, fin = conflit["startDate"], conflit["endDate"]
    if debut > _naif(start):
        # Le véhicule est libre au départ, mais réservé avant la fin demandée
        # (ou la demande n'a pas de date de fin).
        return (
            f"Ce véhicule de prêt est réservé à partir du {debut:%d/%m/%Y} : "
            "indiquez une date de fin antérieure, ou choisissez un autre véhicule."
        )
    if fin is None:
        return (
            f"Ce véhicule de prêt est sorti depuis le {debut:%d/%m/%Y} et sa date de "
            "retour n'est pas renseignée. Renseignez-la sur le prêt en cours, ou "
            "choisissez un autre véhicule."
        )
    return f"Ce véhicule de prêt est déjà prêté jusqu'au {fin:%d/%m/%Y}."


def ensure_available(
    cur,
    loan_vehicle_id: int,
    start: datetime,
    end: datetime | None,
    *,
    exclude_reservation_id: int | None = None,
    exclude_appointment_id: int | None = None,
) -> None:
    """Lève 409 `loanVehicleUnavailable` si le véhicule est pris sur la période."""
    conflit = find_conflict(
        cur,
        loan_vehicle_id,
        start,
        end,
        exclude_reservation_id=exclude_reservation_id,
        exclude_appointment_id=exclude_appointment_id,
    )
    if conflit:
        raise HTTPException(
            status_code=409,
            detail={"code": "loanVehicleUnavailable", "message": message_conflit(conflit, start)},
        )
