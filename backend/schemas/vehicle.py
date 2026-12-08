from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class VehicleBase(BaseModel):
    license_plate: str = Field(..., min_length=2, max_length=32)
    capacity: int = Field(..., gt=0, le=100, description="Seating capacity of vehicle")
    status: Literal["idle", "active", "en_route", "offline"] | None = "idle"
    lat: float | None = Field(None, ge=-90, le=90, allow_inf_nan=False)
    lng: float | None = Field(None, ge=-180, le=180, allow_inf_nan=False)


class VehicleCreate(VehicleBase):
    pass


class VehicleUpdate(BaseModel):
    status: Literal["idle", "active", "en_route", "offline"] | None = None
    lat: float | None = Field(None, ge=-90, le=90, allow_inf_nan=False)
    lng: float | None = Field(None, ge=-180, le=180, allow_inf_nan=False)
    assigned_route_id: str | None = Field(None, max_length=100)
    driver_user_id: int | None = Field(None, gt=0)


class VehicleResponse(VehicleBase):
    id: int
    mode: str = "live"
    assigned_route_id: str | None = None
    driver_user_id: int | None = None
    created_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class RouteAssignmentCandidate(BaseModel):
    route_id: str = Field(..., min_length=1, max_length=100)
    lat: float = Field(..., ge=-90, le=90, allow_inf_nan=False)
    lng: float = Field(..., ge=-180, le=180, allow_inf_nan=False)
    passenger_count: int = Field(default=0, ge=0, le=100)


class VehicleAssignmentRequest(BaseModel):
    vehicle_ids: list[int] | None = Field(None, max_length=100)
    route_candidates: list[RouteAssignmentCandidate] = Field(
        ..., min_length=1, max_length=500
    )


class VehicleAssignmentItem(BaseModel):
    vehicle_id: int
    route_id: str
    cost_meters: int


class VehicleAssignmentResponse(BaseModel):
    status: str
    assignments: list[VehicleAssignmentItem]
    unassigned_vehicle_ids: list[int] = Field(default_factory=list)
    unassigned_route_ids: list[str] = Field(default_factory=list)
