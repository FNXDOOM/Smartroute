from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class VehicleTelemetryUpdate(BaseModel):
    lat: float = Field(..., ge=-90, le=90, allow_inf_nan=False)
    lng: float = Field(..., ge=-180, le=180, allow_inf_nan=False)
    status: Literal["idle", "active", "en_route", "offline"] | None = None
    payload: dict[str, Any] | None = Field(default=None)


class TrackingEventResponse(BaseModel):
    id: int
    vehicle_id: int | None = None
    ride_request_id: int | None = None
    route_plan_id: int | None = None
    event_type: str
    status: str | None = None
    lat: float | None = None
    lng: float | None = None
    payload: dict[str, Any] | None = None
    created_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class VehicleSnapshot(BaseModel):
    id: int
    license_plate: str
    status: str
    lat: float | None = None
    lng: float | None = None
    assigned_route_id: str | None = None

    model_config = ConfigDict(from_attributes=True)


class TrackingFeedResponse(BaseModel):
    status: str
    vehicles: list[VehicleSnapshot]
    events: list[TrackingEventResponse]
