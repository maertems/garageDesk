"""Disponibilité d'un véhicule de prêt sur une période (§ 108) — sans base."""
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException

from app.services.loan_availability import chevauche, ensure_available, find_conflict


def j(jour, heure=0, minute=0, mois=12):
    return datetime(2026, mois, jour, heure, minute)


class Curseur:
    """Rend les réservations d'un véhicule, comme le ferait le SELECT."""

    def __init__(self, lignes):
        self.lignes = lignes
        self.requetes = []

    def execute(self, sql, params=None):
        self.requetes.append((sql, params))

    def fetchall(self):
        _vehicule, debut = self.requetes[-1][1]
        # Reproduit le filtre SQL : prêts non terminés avant le début demandé.
        return [r for r in self.lignes if r["endDate"] is None or r["endDate"] > debut]


def resa(id, debut, fin, appointment_id=None):
    return {"id": id, "appointmentId": appointment_id, "startDate": debut, "endDate": fin}


@pytest.mark.parametrize(
    "debut, fin, autre_debut, autre_fin, attendu",
    [
        # Le cas demandé : prêt en cours jusqu'au 20, réservation à partir du 21.
        (j(21), j(23), j(10), j(20, 23, 59), False),
        (j(19), j(23), j(10), j(20, 23, 59), True),
        # Réservation entièrement avant un prêt à venir.
        (j(1), j(5), j(10), j(20), False),
        # Englobée, englobante.
        (j(12), j(14), j(10), j(20), True),
        (j(5), j(25), j(10), j(20), True),
        # Bornes strictes : départ à l'instant du retour.
        (j(20, 14), j(22), j(10), j(20, 14), False),
        (j(5), j(10, 8), j(10, 8), j(20), False),
        # Prêt existant sans date de fin : bloque tout ce qui finit après son départ.
        (j(21), j(23), j(10), None, True),
        (j(21), None, j(10), None, True),
        (j(1), j(5), j(10), None, False),
        # Demande sans date de fin : bloquée par tout ce qui finit après son début.
        (j(15), None, j(10), j(20), True),
        (j(15), None, j(25), j(28), True),
        (j(21), None, j(10), j(20), False),
    ],
)
def test_chevauche(debut, fin, autre_debut, autre_fin, attendu):
    assert chevauche(debut, fin, autre_debut, autre_fin) is attendu
    # La relation est symétrique.
    assert chevauche(autre_debut, autre_fin, debut, fin) is attendu


def test_vehicule_libre_apres_le_retour():
    cur = Curseur([resa(1, j(10), j(20, 23, 59))])
    assert find_conflict(cur, 4, j(21), j(23)) is None
    assert find_conflict(cur, 4, j(19), j(23))["id"] == 1


def test_pret_sans_date_de_fin_bloque():
    cur = Curseur([resa(7, j(3), None)])
    with pytest.raises(HTTPException) as e:
        ensure_available(cur, 4, j(21), j(23))
    assert e.value.status_code == 409
    assert e.value.detail["code"] == "loanVehicleUnavailable"
    assert "03/12/2026" in e.value.detail["message"]
    assert "retour n'est pas renseignée" in e.value.detail["message"]


def test_message_pret_date():
    cur = Curseur([resa(1, j(10), j(20, 23, 59))])
    with pytest.raises(HTTPException) as e:
        ensure_available(cur, 4, j(19), j(23))
    assert e.value.detail["message"] == "Ce véhicule de prêt est déjà prêté jusqu'au 20/12/2026."


def test_message_reservation_a_venir():
    cur = Curseur([resa(1, j(25), j(28))])
    with pytest.raises(HTTPException) as e:
        ensure_available(cur, 4, j(21), None)
    assert "réservé à partir du 25/12/2026" in e.value.detail["message"]
    # Avec une fin avant le 25, la même demande passe.
    ensure_available(cur, 4, j(21), j(24))


def test_la_reservation_modifiee_ne_se_bloque_pas_elle_meme():
    cur = Curseur([resa(1, j(10), None, appointment_id=50), resa(2, j(1, mois=11), j(5, mois=11))])
    assert find_conflict(cur, 4, j(10), j(22), exclude_reservation_id=1) is None
    assert find_conflict(cur, 4, j(10), j(22), exclude_appointment_id=50) is None
    assert find_conflict(cur, 4, j(10), j(22), exclude_appointment_id=51)["id"] == 1
    # Une réservation sans rendez-vous n'est pas écartée par un identifiant de RDV.
    cur = Curseur([resa(3, j(10), None)])
    assert find_conflict(cur, 4, j(12), None, exclude_appointment_id=50)["id"] == 3


def test_dates_avec_fuseau_ramenees_en_utc():
    # La fiche de réservation envoie de l'ISO en Z ; la base stocke sans fuseau.
    cur = Curseur([resa(1, j(10), j(20, 17))])
    debut = datetime(2026, 12, 20, 17, 0, tzinfo=timezone.utc)
    assert find_conflict(cur, 4, debut, None) is None
    assert cur.requetes[-1][1] == (4, j(20, 17))
    avant = datetime(2026, 12, 20, 16, 59, tzinfo=timezone.utc)
    assert find_conflict(cur, 4, avant, None)["id"] == 1
