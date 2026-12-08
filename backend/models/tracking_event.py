from datetime import datetime
from typing import Any

from sqlalchemy import JSON, DateTime, Float, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from database import Base


class TrackingEvent(Base):
    __tablename__ = "tracking_events"
    __table_args__ = (
        # Feed queries filter by vehicle and order by time.
        Index("ix_tracking_events_vehicle_id_created_at", "vehicle_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    vehicle_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("vehicles.id"), nullable=True, index=True
    )
    ride_request_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("ride_requests.id"), nullable=True, index=True
    )
    route_plan_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("route_plans.id"), nullable=True, index=True
    )
    event_type: Mapped[str] = mapped_column(String, nullable=False)
    status: Mapped[str | None] = mapped_column(String, nullable=True)
    lat: Mapped[float | None] = mapped_column(Float, nullable=True)
    lng: Mapped[float | None] = mapped_column(Float, nullable=True)
    payload: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), index=True
    )
