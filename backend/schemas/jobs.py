from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class JobRunResponse(BaseModel):
    id: int
    job_name: str
    status: str
    triggered_by_user_id: int | None = None
    is_scheduled: bool
    summary: dict | None = None
    error_message: str | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class DemandSnapshotResponse(BaseModel):
    id: int
    job_run_id: int
    h3_index: str
    lat: float
    lng: float
    lookback_days: int
    historical_request_count: int
    predicted_demand: float
    model_name: str | None = None
    method: str | None = None
    created_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True, protected_namespaces=())


class VehicleRebalanceSuggestionResponse(BaseModel):
    id: int
    job_run_id: int
    vehicle_id: int
    target_h3_index: str
    target_lat: float
    target_lng: float
    score: float
    reason: str | None = None
    created_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class BackgroundJobStatusResponse(BaseModel):
    status: str
    scheduler_running: bool
    cluster_interval_seconds: int
    demand_interval_seconds: int
    rebalance_interval_seconds: int
    last_cluster_run_at: datetime | None = None
    last_demand_run_at: datetime | None = None
    last_rebalance_run_at: datetime | None = None
    active_tasks: list[str] = Field(default_factory=list)
