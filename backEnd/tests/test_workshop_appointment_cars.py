"""Vue atelier : véhicules en rendez-vous ajoutés à la liste (§ 111) — sans base."""
from datetime import date, datetime

from app.routers.workshop import merge_appointment_cars
from app.schemas.workshop import WorkshopCarResponse


def attente(vid, doc="OR"):
    return {"vehicleId": vid, "brand": "Peugeot", "model": "205", "type": None, "licensePlate": f"AA-{vid:03}-AA",
            "clientId": 1, "clientFirstName": "A", "clientLastName": "B",
            "latestDocDate": date(2026, 12, 1), "latestDocType": doc, "lastPlanningDate": None}


def rdv(aid, vid, jour, heure=8, sous_type="reception"):
    return {"appointmentId": aid, "appointmentStartTime": datetime(2026, 12, jour, heure),
            "appointmentSubType": sous_type, "vehicleId": vid, "brand": "Renault", "model": "Clio",
            "type": None, "licensePlate": f"BB-{vid:03}-BB", "clientId": 2,
            "clientFirstName": "C", "clientLastName": "D"}


def test_sans_rendez_vous_la_liste_est_inchangee():
    cars = [attente(1), attente(2)]
    assert merge_appointment_cars(cars, []) == cars


def test_vehicule_en_rendez_vous_sans_document_ajoute_en_tete():
    r = merge_appointment_cars([attente(1)], [rdv(50, 9, 22)])
    assert [c["vehicleId"] for c in r] == [9, 1]
    car = WorkshopCarResponse(**r[0])
    assert car.latestDocType is None and car.appointmentId == 50
    assert car.model_dump()["appointmentStartTime"] == "2026-12-22T08:00:00Z"


def test_vehicule_deja_en_attente_garde_sa_ligne_et_gagne_son_rendez_vous():
    r = merge_appointment_cars([attente(1), attente(2)], [rdv(51, 2, 23, sous_type="restitution")])
    assert [c["vehicleId"] for c in r] == [1, 2]
    assert r[0].get("appointmentId") is None
    assert r[1]["appointmentId"] == 51 and r[1]["latestDocType"] == "OR"
    assert r[1]["appointmentSubType"] == "restitution"


def test_un_vehicule_une_seule_fois_premier_rendez_vous_retenu():
    r = merge_appointment_cars([], [rdv(60, 9, 21), rdv(61, 8, 22), rdv(62, 9, 24)])
    assert [(c["vehicleId"], c["appointmentId"]) for c in r] == [(9, 60), (8, 61)]
