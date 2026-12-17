"""SMS au déplacement d'un rendez-vous (§ 110) — sans base ni envoi réel."""
from contextlib import contextmanager
from datetime import datetime

import pytest

import app.services.notification_service as notif
from app.routers.appointments import _doit_prevenir
from app.schemas.appointment import AppointmentUpdate

AVANT = datetime(2026, 12, 21, 8, 0)
APRES = datetime(2026, 12, 22, 13, 0)


def rdv(debut, type_="client", client=7):
    return {"startTime": debut, "appointmentType": type_, "clientId": client}


@pytest.mark.parametrize(
    "demande, ancien, apres, attendu",
    [
        (True, AVANT, rdv(APRES), True),            # déplacé et demandé
        (False, AVANT, rdv(APRES), False),          # déplacé, non demandé
        (True, AVANT, rdv(AVANT), False),           # demandé, mais rien n'a bougé
        (True, AVANT, rdv(APRES, "note", None), False),  # une note n'a pas de client
        (True, AVANT, rdv(APRES, client=None), False),
    ],
)
def test_doit_prevenir(demande, ancien, apres, attendu):
    assert _doit_prevenir(demande, ancien, apres) is attendu


def test_notify_client_n_est_pas_une_colonne():
    # Le champ existe sur le schéma, et la route le retire avant l'UPDATE.
    updates = AppointmentUpdate(prestation="Vidange", notifyClient=True).model_dump(
        exclude_unset=True, by_alias=True
    )
    assert updates.pop("notifyClient") is True
    assert updates == {"prestation": "Vidange"}


@pytest.fixture
def envoi(monkeypatch):
    """Canal SMS factice, client et réglages fixés ; capture messages et journal."""
    etat = {"messages": [], "journal": [], "reglages": {}, "client": {
        "startTime": APRES, "appointmentType": "client", "clientId": 7,
        "firstName": "Camille", "lastName": "DUVERGER", "email": "", "phone": "0611500721",
        "brand": "Peugeot", "model": "205",
    }}

    class Cur:
        def execute(self, sql, params=None):
            self.sql = sql

        def fetchone(self):
            return etat["client"]

    @contextmanager
    def faux_curseur(commit=False):
        yield Cur()

    def reglages():
        base = {
            "notificationOnCreate": False,
            "notificationMessageOnCreate": notif.DEFAULT_MESSAGE_CREATE,
            "notificationMessageOnReschedule": notif.DEFAULT_MESSAGE_RESCHEDULE,
        }
        return {**base, **etat["reglages"]}

    monkeypatch.setattr(notif, "db_cursor", faux_curseur)
    monkeypatch.setattr(notif, "get_notification_settings", reglages)
    monkeypatch.setattr(notif, "get_endpoints", lambda: [{"type": "sms", "baseUrl": "http://sms"}])
    monkeypatch.setattr(
        notif, "_send_to_endpoint",
        lambda base, dest, msg: (etat["messages"].append((dest, msg)) or (True, None)),
    )
    monkeypatch.setattr(notif, "log_notification", lambda **kw: etat["journal"].append(kw))
    return etat


def test_message_de_deplacement(envoi):
    r = notif.send_notification_on_reschedule(12, triggered_by="garage")
    assert r == {"sent": 1, "failed": 0, "skipped": 0, "message": None}
    dest, message = envoi["messages"][0]
    assert dest == "0611500721"
    # 13:00 UTC le 22 décembre = 14:00 à Paris.
    assert message == (
        "Bonjour Camille DUVERGER, votre rendez-vous est déplacé au 22/12/2026 à 14:00. "
        "Véhicule: Peugeot 205."
    )
    assert envoi["journal"][0]["notification_type"] == "onReschedule"
    assert envoi["journal"][0]["appointment_id"] == 12
    assert envoi["journal"][0]["triggered_by"] == "garage"


def test_deplacement_envoye_meme_si_la_notification_de_creation_est_coupee(envoi):
    # Réglage global coupé : la création n'envoie rien, le déplacement demandé si.
    assert notif.send_notification_on_create(12)["sent"] == 0
    assert envoi["messages"] == []
    assert notif.send_notification_on_reschedule(12)["sent"] == 1


def test_modele_de_deplacement_personnalise(envoi):
    envoi["reglages"] = {"notificationMessageOnReschedule": "Nouveau créneau : #JOUR#/#MOIS# #HEURE#"}
    notif.send_notification_on_reschedule(12)
    assert envoi["messages"][0][1] == "Nouveau créneau : 22/12 14:00"


def test_client_sans_telephone_avertit(envoi):
    envoi["client"]["phone"] = ""
    r = notif.send_notification_on_reschedule(12)
    assert r["sent"] == 0 and r["skipped"] == 1
    assert "client sans téléphone" in r["message"]
    assert envoi["journal"][0]["success"] is False


def test_creation_inchangee(envoi):
    envoi["reglages"] = {"notificationOnCreate": True}
    notif.send_notification_on_create(12)
    assert envoi["messages"][0][1].startswith("Bonjour Camille DUVERGER, votre rendez-vous est prévu le 22/12/2026 à 14:00")
    assert envoi["journal"][0]["notification_type"] == "onCreate"
