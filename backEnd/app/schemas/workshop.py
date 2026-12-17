from datetime import date, datetime
from typing import Optional
from pydantic import field_serializer
from app.schemas.common import CamelModel, serialize_datetime_iso_utc


class WorkshopCarResponse(CamelModel):
    vehicleId: int
    brand: Optional[str] = None
    model: Optional[str] = None
    type: Optional[str] = None
    licensePlate: Optional[str] = None
    clientId: int
    clientFirstName: Optional[str] = None
    clientLastName: Optional[str] = None
    latestDocDate: Optional[date] = None
    latestDocType: Optional[str] = None
    lastPlanningDate: Optional[date] = None
    # Rendez-vous client de la semaine demandée (`weekStart`), le premier s'il y en
    # a plusieurs. Un véhicule peut figurer ici pour ce seul motif : il n'a alors
    # aucun document, et `latestDocType` est nul.
    appointmentId: Optional[int] = None
    appointmentStartTime: Optional[datetime] = None
    appointmentSubType: Optional[str] = None

    @field_serializer("appointmentStartTime")
    def _serialize_appt_start(self, dt: Optional[datetime]) -> Optional[str]:
        return serialize_datetime_iso_utc(dt) if dt is not None else None
