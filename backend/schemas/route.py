from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class RouteWaypoint(BaseModel):
    stop_id: int | None = None
    lat: float = Field(..., ge=-90, le=90, allow_inf_nan=False)
    lng: float = Field(..., ge=-180, le=180, allow_inf_nan=False)
    waypoint_type: str = Field(
        ..., min_length=1, max_length=20
    )  # pickup | dropoff | depot
    passenger_ids: list[int] = Field(default_factory=list, max_length=100)


class VRPRequest(BaseModel):
    vehicle_ids: list[int] = Field(..., min_length=1, max_length=100)
    virtual_stop_ids: list[int] = Field(..., max_length=500)
    depot_lat: float = Field(..., ge=-90, le=90, allow_inf_nan=False)
    depot_lng: float = Field(..., ge=-180, le=180, allow_inf_nan=False)
    source_cluster_run_id: int | None = None


class RouteLeg(BaseModel):
    """One driving leg between two consecutive waypoints; `geometry` is that leg's own polyline so clients can draw the route stop by stop."""

    index: int
    geometry: list[list[float]] = Field(default_factory=list)
    distance_meters: float = 0
    duration_seconds: float = 0
    begin_shape_index: int | None = None
    end_shape_index: int | None = None


class RouteSolution(BaseModel):
    route_id: str
    vehicle_id: int
    waypoints: list[RouteWaypoint]
    total_distance_meters: float
    estimated_duration_seconds: float
    geometry: list[list[float]] = Field(default_factory=list)
    legs: list[RouteLeg] = Field(default_factory=list)
    maneuvers: list[dict] = Field(default_factory=list)


class OptimizedRouteResponse(BaseModel):
    status: str
    routes: list[RouteSolution]
    unassigned_stops: list[int] = Field(default_factory=list)


class RouteWaypointRecordResponse(BaseModel):
    id: int
    sequence: int
    stop_id: int | None = None
    lat: float
    lng: float
    waypoint_type: str
    passenger_ids: list[int] = Field(default_factory=list)
    created_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class RoutePlanResponse(BaseModel):
    id: int
    route_id: str
    vehicle_id: int
    source_cluster_run_id: int | None = None
    status: str
    depot_lat: float
    depot_lng: float
    total_distance_meters: float
    estimated_duration_seconds: float
    route_metadata: dict | None = None
    # Promoted from ``route_metadata`` so a driver client can draw the route without reaching into an untyped dict.
    geometry: list[list[float]] = Field(default_factory=list)
    legs: list[RouteLeg] = Field(default_factory=list)
    problem: str = "pdp"
    created_at: datetime | None = None
    waypoints: list[RouteWaypointRecordResponse] = Field(default_factory=list)

    model_config = ConfigDict(from_attributes=True)


class RouteHistoryResponse(BaseModel):
    status: str
    routes: list[RoutePlanResponse]
