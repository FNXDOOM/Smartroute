from datetime import datetime
from typing import TYPE_CHECKING, Any

from sqlalchemy import JSON, DateTime, Float, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from database import Base

if TYPE_CHECKING:
    from models.cluster_run import ClusterRun
    from models.route_waypoint import RouteWaypointRecord
    from models.user import User
    from models.vehicle import Vehicle


class RoutePlan(Base):
    __tablename__ = "route_plans"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    route_id: Mapped[str] = mapped_column(
        String, unique=True, index=True, nullable=False
    )
    vehicle_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("vehicles.id"), nullable=False
    )
    source_cluster_run_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("cluster_runs.id"), nullable=True
    )
    status: Mapped[str] = mapped_column(String, default="solved", nullable=False)
    mode: Mapped[str] = mapped_column(
        "ride_mode", String, default="live", nullable=False, index=True
    )
    demo_run_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    depot_lat: Mapped[float] = mapped_column(Float, nullable=False)
    depot_lng: Mapped[float] = mapped_column(Float, nullable=False)
    total_distance_meters: Mapped[float] = mapped_column(
        Float, default=0.0, nullable=False
    )
    estimated_duration_seconds: Mapped[float] = mapped_column(
        Float, default=0.0, nullable=False
    )
    created_by_user_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id"), nullable=True
    )
    route_metadata: Mapped[dict[str, Any] | None] = mapped_column(
        "metadata", JSON, nullable=True
    )
    created_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    vehicle: Mapped["Vehicle"] = relationship("Vehicle")
    source_cluster_run: Mapped["ClusterRun | None"] = relationship("ClusterRun")
    created_by: Mapped["User | None"] = relationship("User")
    waypoints: Mapped[list["RouteWaypointRecord"]] = relationship(
        "RouteWaypointRecord",
        back_populates="route_plan",
        cascade="all, delete-orphan",
        order_by="RouteWaypointRecord.sequence",
    )
