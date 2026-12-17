from datetime import date, timedelta
from fastapi import APIRouter, Depends, Query
from app.database import db_cursor
from app.auth import get_current_user
from app.schemas.workshop import WorkshopCarResponse

router = APIRouter(tags=["workshop"])

TERMINAL_STATUSES = ("comptabilise", "edite", "annule", "notFound")
WORKSHOP_TYPES = ("OR", "Fact")


@router.get(
    "/workshopCarsAvailable",
    response_model=list[WorkshopCarResponse],
    summary="Voitures en attente de réparation à une date donnée",
    description=(
        "Retourne les voitures dont le document le plus récent (OR ou Facture, "
        "à la date demandée) est encore actif — c'est-à-dire dont le statut n'est ni "
        "`comptabilise`, ni `edite`, ni `annule`, ni `notFound`. Les devis sont exclus. "
        "Avec `weekStart` (un lundi), s'y ajoutent les véhicules qui ont un rendez-vous "
        "client dans cette semaine, même sans document."
    ),
)
def list_workshop_cars(
    target_date: date | None = Query(None, alias="date"),
    week_start: date | None = Query(None, alias="weekStart"),
    current_user: dict = Depends(get_current_user),
):
    if target_date is None:
        target_date = date.today()

    status_ph = ", ".join(["%s"] * len(TERMINAL_STATUSES))
    type_ph = ", ".join(["%s"] * len(WORKSHOP_TYPES))

    # Algo : pour chaque véhicule, on identifie son dernier OR ou Facture
    # (dateDoc DESC, id DESC) parmi ceux dont dateDoc <= target_date.
    # On ne garde le véhicule que si ce document le plus récent est encore actif.
    sql = f"""
        WITH latest_bill AS (
            SELECT
                vehicleId,
                dateDoc,
                type,
                status,
                ROW_NUMBER() OVER (
                    PARTITION BY vehicleId
                    ORDER BY dateDoc DESC, id DESC
                ) AS rn
            FROM bills
            WHERE vehicleId IS NOT NULL
              AND dateDoc IS NOT NULL
              AND dateDoc <= %s
              AND type IN ({type_ph})
        ),
        last_planning AS (
            SELECT vehicleId, MAX(planDate) AS lastPlanningDate
            FROM workshopPlanning
            GROUP BY vehicleId
        )
        SELECT
            v.id           AS vehicleId,
            v.brand        AS brand,
            v.model        AS model,
            v.type         AS type,
            v.licensePlate AS licensePlate,
            c.id           AS clientId,
            c.firstName    AS clientFirstName,
            c.lastName     AS clientLastName,
            lb.dateDoc     AS latestDocDate,
            lb.type        AS latestDocType,
            lp.lastPlanningDate AS lastPlanningDate
        FROM latest_bill lb
        JOIN vehicles v ON v.id = lb.vehicleId
        JOIN clients  c ON c.id = (
            SELECT b2.customerId FROM bills b2
            WHERE b2.vehicleId = lb.vehicleId AND b2.customerId IS NOT NULL
            ORDER BY b2.dateDoc DESC, b2.id DESC
            LIMIT 1
        )
        LEFT JOIN last_planning lp ON lp.vehicleId = lb.vehicleId
        WHERE lb.rn = 1
          AND lb.status NOT IN ({status_ph})
        ORDER BY GREATEST(lb.dateDoc, COALESCE(lp.lastPlanningDate, '0001-01-01')) DESC,
                 v.brand, v.licensePlate
    """
    params = (target_date, *WORKSHOP_TYPES, *TERMINAL_STATUSES)
    with db_cursor() as cur:
        cur.execute(sql, params)
        rows = cur.fetchall()
        rdv = []
        if week_start is not None:
            # Les véhicules attendus en rendez-vous cette semaine. Un véhicule
            # reçu sans OR encore saisi (ou pas encore synchronisé) n'était pas
            # dans la liste : impossible de le poser sur le planning.
            # `DATE(startTime)` porte sur la valeur stockée (UTC) : sans effet aux
            # heures d'ouverture d'un garage.
            cur.execute(
                """
                SELECT a.id AS appointmentId, a.startTime AS appointmentStartTime,
                       a.appointmentSubType AS appointmentSubType,
                       v.id AS vehicleId, v.brand, v.model, v.type, v.licensePlate,
                       c.id AS clientId, c.firstName AS clientFirstName, c.lastName AS clientLastName
                FROM appointments a
                JOIN vehicles v ON v.id = a.vehicleId
                JOIN clients  c ON c.id = a.clientId
                WHERE a.appointmentType = 'client'
                  AND DATE(a.startTime) BETWEEN %s AND %s
                ORDER BY a.startTime, a.id
                """,
                (week_start, week_start + timedelta(days=6)),
            )
            rdv = cur.fetchall()
    return [WorkshopCarResponse(**r) for r in merge_appointment_cars(rows, rdv)]


def merge_appointment_cars(cars: list[dict], appointments: list[dict]) -> list[dict]:
    """Ajoute aux véhicules « en attente » ceux qui ont un rendez-vous.

    Un véhicule déjà en attente garde sa ligne et y gagne son rendez-vous ; les
    autres sont ajoutés EN TÊTE, dans l'ordre des rendez-vous. Un véhicule n'apparaît
    qu'une fois : s'il a plusieurs rendez-vous dans la semaine, le premier est retenu
    (`appointments` est trié par heure).
    """
    premier: dict[int, dict] = {}
    for a in appointments:
        premier.setdefault(a["vehicleId"], a)

    champs_rdv = ("appointmentId", "appointmentStartTime", "appointmentSubType")
    en_attente = set()
    sortie = []
    for car in cars:
        en_attente.add(car["vehicleId"])
        a = premier.get(car["vehicleId"])
        sortie.append({**car, **{k: a[k] for k in champs_rdv}} if a else car)
    nouveaux = [a for vid, a in premier.items() if vid not in en_attente]
    return nouveaux + sortie
